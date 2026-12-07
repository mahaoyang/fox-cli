import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createClaudeAdapter } from '../server/infrastructure/providers/claude.mjs';
import { previewMessages } from '../shared/policies/history-preview.js';
import { extensions } from '../shared/policies/providers.js';
import { quotaValues } from '../public/features/usage/adapters.js';
import { pricing } from '../public/components/model-pricing.js';

const directory = await mkdtemp(path.join(os.tmpdir(), 'fox-claude-stream-'));
const packets = [], invocations = [];
const models = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', supportsEffort: true, supportedEffortLevels: ['low', 'high', 'max'] },
  { value: 'haiku', resolvedModel: 'claude-haiku-5-5', supportsEffort: true, supportedEffortLevels: ['low', 'high', 'xhigh'] },
  { value: 'claude-haiku-4-5-20251001', supportsEffort: false },
];
let emptyUsage = 0;
function spawn(_binary, args) {
  invocations.push(args);
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    kill() { child.killed = true; },
  });
  const send = packet => child.stdout.write(JSON.stringify(packet) + '\n');
  child.stdin.once('data', chunk => {
    const payload = JSON.parse(chunk);
    if (payload.type === 'control_request') {
      const response = payload.request.subtype === 'initialize' ? { models } : emptyUsage-- > 0 ? { rate_limits_available: true } : {
        subscription_type: 'pro', rate_limits_available: true, rate_limits: {
          five_hour: { utilization: 0, resets_at: '2026-12-07T13:40:00Z' },
          seven_day: { utilization: 61, resets_at: '2026-12-08T21:00:00Z' },
        },
      };
      send({ type: 'control_response', response: { request_id: 'fox', subtype: 'success', response } });
    } else {
      const nativeId = args.at(-1);
      const id = args.includes('--resume') ? 'second' : 'first';
      const stream = event => send({ type: 'stream_event', event });
      const snapshot = (uuid, content) => send({ type: 'assistant', uuid, message: { id, content: [content] } });
      stream({ type: 'message_start', message: { id } });
      stream({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } });
      snapshot(id + '-thought', { type: 'thinking', thinking: '' });
      stream({ type: 'content_block_stop', index: 0 });
      stream({ type: 'content_block_start', index: 1, content_block: { type: 'text' } });
      stream({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Fox ' } });
      snapshot(id + '-text', { type: 'text', text: 'Fox reply' });
      stream({ type: 'content_block_delta', index: 2, delta: { type: 'thinking_delta', thinking: '', estimated_tokens: 50 } });
      stream({ type: 'content_block_delta', index: 3, delta: { type: 'input_json_delta', partial_json: '{"path":"abc"}' } });
      stream({ type: 'message_delta', usage: { output_tokens: 70 } });
      stream({ type: 'content_block_stop', index: 1 });
      snapshot(id + '-text', { type: 'text', text: 'Fox reply' });
      send({ type: 'result', subtype: 'success', session_id: nativeId, is_error: false });
    }
    child.stdout.end();
    setImmediate(() => child.emit('close', 0));
  });
  return child;
}
const adapter = createClaudeAdapter({
  spawn, resolve: () => 'fixture', defaultModel: () => 'haiku', directory,
  configDirectory: directory, emit: packet => packets.push(packet), redact: value => value, usageRetryMs: 0,
});
try {
  const { configOptions: [catalog, effort] } = await adapter.call('fox/modelOptions');
  assert.deepEqual(catalog.options.map(o => o.value), models.map(o => o.value));
  assert.deepEqual(effort.options.map(o => o.value), ['auto', 'low', 'high', 'xhigh']);
  assert.deepEqual(pricing.modelPrice({ provider: 'claude' }, catalog.options[0]), [4, 20, 0.2]);
  assert.deepEqual(pricing.modelPrice({ provider: 'claude' }, catalog.options[2]), [1, 5, 0.1]);
  const { data } = await adapter.call('account/usage');
  assert.deepEqual(quotaValues('claude', data, Date.parse('2026-12-07T12:00:00Z')), { top: '100%', bottom: '39%' });
  assert.equal(data.rateLimits.secondary.resetsAt, Date.parse('2026-12-08T21:00:00Z') / 1000);
  emptyUsage = 1;
  assert.match((await adapter.call('account/usage')).message, /额度字段为空/);
  assert(!extensions(await adapter.call('initialize')).includes('_session/steer'));
  const session = await adapter.call('session/new', { cwd: directory, reasoningEffort: 'xhigh' });
  const { sessionId, nativeSessionId } = session;
  const prompt = { sessionId, prompt: [{ type: 'text', text: 'Hello' }] };
  await adapter.call('session/prompt', prompt);
  assert.equal(invocations.at(-1)[invocations.at(-1).indexOf('--effort') + 1], 'xhigh');
  const progress = packets.map(p => p.update._meta?.fox).filter(m => m?.kind === 'output_progress').map(m => m.tokens);
  assert.deepEqual(progress, [1, 51, 55, 70], 'text, thinking and tool input estimates, then the actual count');

  // A native log can survive a restart without Fox's successful-turn marker.
  const project = path.join(directory, 'projects', 'project');
  await mkdir(project, { recursive: true });
  await writeFile(path.join(project, nativeSessionId + '.jsonl'), '');
  await unlink(path.join(directory, nativeSessionId));
  await adapter.call('session/load', { ...session, model: 'haiku', reasoningEffort: 'high' });
  await adapter.call('session/prompt', prompt);
  assert(invocations.at(-1).includes('--resume'));
  assert.deepEqual(previewMessages(packets).map(({ text }) => text), ['Fox reply', 'Fox reply']);
  const updated = await adapter.call('session/set_config_option', { sessionId, configId: 'model', value: models[2].value });
  assert.equal(updated.configOptions.length, 1);
  const switchedBack = await adapter.call('session/set_config_option', { sessionId, configId: 'model', value: 'haiku' });
  assert.equal(switchedBack.configOptions[1].currentValue, 'auto');
} finally {
  adapter.kill();
  await rm(directory, { recursive: true, force: true });
}
console.log('PASS: Claude streamed blocks, resume without marker, advertised models and effort, reference prices and subscription windows');

{
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { claudeCachedUsage } = await import('../server/infrastructure/providers/claude-control.mjs');
  const folder = mkdtempSync(`${tmpdir()}/fox-usage-`), file = `${folder}/.claude.json`;
  const save = accountUuid => writeFileSync(file, JSON.stringify({ oauthAccount: { accountUuid: 'a' },
    cachedUsageUtilization: { accountUuid, fetchedAtMs: 5, utilization: { five_hour: { utilization: 7 } } } }));
  save('a');
  assert.equal(claudeCachedUsage(file).rateLimits.primary.usedPercent, 7);
  assert.equal(claudeCachedUsage(file).fetchedAt, 5);
  save('other');
  assert.equal(claudeCachedUsage(file), null, 'another account\'s snapshot is ignored');
  rmSync(folder, { recursive: true });
}
