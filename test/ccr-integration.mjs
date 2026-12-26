import { expertToolVersion } from '../shared/contracts/expert.js';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-ccr-'));
const ccrUsage = { currency: 'USD', used_micros: '1250000', remaining_micros: '8750000', model_reference_prices: { 'claude-sonnet-4-6': [3, 15, 0.3] } };
let catalogRequests = 0;
let codexCatalogRequests = 0;
const gateway = http.createServer((req, res) => {
  assert.equal(req.headers.authorization, 'Bearer test-ccr-key');
  assert.equal(req.method, 'GET');
  if (req.url === '/api/key/usage') { res.end(JSON.stringify(ccrUsage)); return; }
  catalogRequests++;
  assert.match(req.url, /^\/api\/(openai|anthropic)\/v1\/models$/);
  const data = req.url.includes('anthropic')
    ? [{ id: 'claude-sonnet-4-6' }, { id: 'claude-haiku-5-5' }, { id: 'team-review' }]
    : [{ id: 'gpt-test' }, ...(++codexCatalogRequests === 1 ? [] : [{ id: 'gpt-5.6-luna' }])];
  res.end(JSON.stringify({ data }));
});
gateway.listen(0, '127.0.0.1');
await once(gateway, 'listening');

let child;
const streamAbort = new AbortController();
try {
  const source = await fs.readFile(new URL('./fixtures/ccr-client.mjs', import.meta.url), 'utf8');
  const codexPath = path.join(root, 'codex-fixture');
  const systemBin = path.join(root, 'bin');
  await fs.mkdir(systemBin, { recursive: true });
  await fs.writeFile(codexPath, source, { mode: 0o700 });
  await fs.writeFile(path.join(systemBin, 'claude'), source, { mode: 0o700 });
  child = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, PATH: `${systemBin}${path.delimiter}${process.env.PATH || ''}`, FOX_DATA_DIR: root, FOX_DESKTOP: '0', FOX_HOME_MODE: 'isolated', PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '', errors = '';
  child.stderr.on('data', chunk => errors += chunk);
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(errors || 'startup timeout')), 15000);
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = output.match(/FOX_READY:(\d+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    child.once('exit', () => { clearTimeout(timer); reject(new Error(errors)); });
  });
  async function api(route, body) {
    const response = await fetch(`http://127.0.0.1:${port}/api/instances${route}`, body === undefined ? {} : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const value = await response.json();
    assert(response.ok, JSON.stringify(value));
    assert(!JSON.stringify(value).includes('test-ccr-key'));
    return value;
  }
  const { instance } = await api('', { provider: 'ccr', ccrUrl: `http://127.0.0.1:${gateway.address().port}`, apiKey: 'test-ccr-key', codexPath });
  const profile = `/${instance.id}`;
  const { init } = await api(`${profile}/start`, {});
  assert.equal(init.agentInfo.name, 'CCR 客户端');
  assert.deepEqual((await api(`${profile}/usage`, {})).usage, { provider: 'ccr', ...ccrUsage });
  const catalog = await api(`${profile}/model-options`);
  assert.deepEqual(catalog.configOptions[0].options.map(option => option.value), ['gpt-test', 'claude-sonnet-4-6', 'claude-haiku-5-5', 'team-review', 'gpt-5.6-luna']);
  const preview = await api(`${profile}/model-options?model=claude-haiku-5-5`);
  assert.deepEqual(preview.configOptions[1].options.map(option => option.value), ['auto', 'low', 'medium', 'high']);
  const codex = await api(`${profile}/sessions`, { settings: { model: 'gpt-test' } });
  const claude = await api(`${profile}/sessions`, { settings: { model: 'claude-haiku-5-5' } });
  assert(init.agentCapabilities._meta.fox.extensionMethods.includes('session/compact'));
  assert(init.agentCapabilities._meta.fox.extensionMethods.includes('_session/steer'));
  assert.equal(codex.session.executionClient, 'codex');
  assert.equal(codex.session.foxExpertTool, expertToolVersion);
  assert.equal(claude.session.executionClient, 'claude');
  assert.equal(catalog.configOptions[0].options.find(option => option.value === 'team-review')._meta.fox.executionClient, 'claude');
  assert.equal((await api(`${profile}/compact`, { sessionId: claude.sessionId })).status, 'failed');
  const effort = await api(`${profile}/model`, { sessionId: claude.sessionId, configId: 'reasoning_effort', value: 'high' });
  assert.equal(effort.session.configOptions[1].currentValue, 'high');
  const events = await fetch(`http://127.0.0.1:${port}/api/events/${instance.id}`, { signal: streamAbort.signal });
  assert(events.ok);
  const reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
  let eventText = '';
  async function nextContext(sessionId) {
    for (;;) {
      const end = eventText.indexOf('\n\n');
      if (end === -1) {
        const chunk = await reader.read();
        assert(!chunk.done);
        eventText += chunk.value;
        continue;
      }
      const frame = eventText.slice(0, end);
      eventText = eventText.slice(end + 2);
      if (!frame.startsWith('event: acp-update\n')) continue;
      const packet = JSON.parse(frame.split('\ndata: ')[1]);
      const context = packet.update?._meta?.fox?.context;
      if (packet.sessionId === sessionId && context) return context;
    }
  }
  const timeout = setTimeout(() => streamAbort.abort(), 10000);
  for (const { sessionId } of [codex, claude]) {
    assert.equal((await api(`${profile}/prompt`, { sessionId, text: 'First' })).result.stopReason, 'end_turn');
  }
  const codexContext = await nextContext(codex.sessionId);
  assert.equal(codexContext.used, 24000);
  const claudeContext = await nextContext(claude.sessionId);
  assert.equal(claudeContext.used, 10000);
  assert.equal(claudeContext.percentage, 5);
  const completedClaudeContext = claudeContext.turnUsage ? claudeContext : await nextContext(claude.sessionId);
  assert.deepEqual(completedClaudeContext.turnUsage, {
    uncachedInput: 3000, cacheRead: 5000, cacheWrite: 1000, output: 1000, observedRequests: 1,
  });
  const failedCompact = await api(`${profile}/compact`, { sessionId: claude.sessionId });
  assert.equal(failedCompact.status, 'failed');
  assert.match(failedCompact.error, /Not enough messages/);
  clearTimeout(timeout);
  streamAbort.abort();
  for (const { session } of [codex, claude]) {
    assert.deepEqual(session.configOptions[0].options.map(option => option.value), ['gpt-test', 'claude-sonnet-4-6', 'claude-haiku-5-5', 'team-review', 'gpt-5.6-luna']);
  }
  async function switchModel(sessionId, value) {
    const { session } = await api(`${profile}/model`, { sessionId, value });
    assert.equal(session.sessionId, sessionId);
    assert.equal(session.configOptions[0].currentValue, value);
    assert.deepEqual(session.configOptions[0].options.map(option => option.value), ['gpt-test', 'claude-sonnet-4-6', 'claude-haiku-5-5', 'team-review', 'gpt-5.6-luna']);
    return session;
  }
  const switched = await switchModel(codex.sessionId, 'claude-sonnet-4-6');
  assert.equal(switched.ccrThreads.codex, codex.session.nativeSessionId);
  assert.equal(switched.executionClient, 'claude');
  assert.notEqual(switched.nativeSessionId, codex.session.nativeSessionId);
  await api(`${profile}/prompt`, { sessionId: codex.sessionId, text: 'After switching to Claude' });
  assert.equal((await api(`${profile}/compact`, { sessionId: codex.sessionId })).status, 'completed');
  const alias = await switchModel(codex.sessionId, 'team-review');
  assert.equal(alias.executionClient, 'claude');
  assert.equal(alias.nativeSessionId, switched.nativeSessionId);
  await switchModel(codex.sessionId, 'claude-sonnet-4-6');
  const reverse = await switchModel(claude.sessionId, 'gpt-test');
  assert.equal(reverse.ccrThreads.claude, claude.session.nativeSessionId);
  assert.equal(reverse.foxExpertTool, expertToolVersion, 'first switch to a new Codex thread');
  await api(`${profile}/prompt`, { sessionId: claude.sessionId, text: 'After switching to Codex' });
  await api(`${profile}/stop`, {});
  await api(`${profile}/select-session`, { sessionId: codex.sessionId, connect: true });
  assert.equal(catalogRequests, 6, 'initial discovery should recover an omitted model and reconnect should reuse the cache');
  await api(`${profile}/prompt`, { sessionId: codex.sessionId, text: 'Resume Claude' });
  const restored = await switchModel(codex.sessionId, 'gpt-test');
  assert.equal(restored.nativeSessionId, codex.session.nativeSessionId);
  assert.equal(restored.executionClient, 'codex');
  assert.equal(restored.foxExpertTool, expertToolVersion, 'reconnected through Claude back to Codex');
  await api(`${profile}/prompt`, { sessionId: codex.sessionId, text: 'Resume Codex' });
  const backToClaude = await switchModel(codex.sessionId, 'claude-sonnet-4-6');
  assert.equal(backToClaude.nativeSessionId, switched.ccrThreads.claude);
  await api(`${profile}/prompt`, { sessionId: codex.sessionId, text: 'Reuse Claude' });
  assert.equal((await switchModel(codex.sessionId, 'gpt-test')).nativeSessionId, codex.session.nativeSessionId);
  const backgroundList = sid => api(`${profile}/background-task?sessionId=${encodeURIComponent(sid)}`);
  assert.deepEqual((await backgroundList(codex.sessionId)).tasks, [
    { toolCallId: 'claude-background:ccr-preview', title: 'CCR preview', actions: ['stop'] },
  ]);
  assert.deepEqual((await backgroundList(claude.sessionId)).tasks, []);
  await api(`${profile}/background-task`, { sessionId: codex.sessionId, toolCallId: 'claude-background:ccr-preview', action: 'stop' });
  assert.deepEqual((await backgroundList(codex.sessionId)).tasks, []);
  assert.deepEqual((await fs.readFile(path.join(root, 'client-invocations'), 'utf8')).trim().split('\n'), [
    'codex/turn', 'claude/new', 'claude/new', 'codex/turn', 'claude/resume', 'codex/turn', 'claude/resume',
  ]);
  await api(`${profile}/stop`, {});
  const claudeId = switched.ccrThreads.claude;
  const claudeFiles = () => fs.readdir(root, { recursive: true }).then(files =>
    files.filter(file => path.basename(file) === `${claudeId}.jsonl` ||
      (file.includes('.ccr') && path.basename(file) === claudeId)));
  assert.equal((await claudeFiles()).length, 3);
  await api(`${profile}/archive-session`, { sessionId: codex.sessionId });
  const deletion = await api(`${profile}/delete-session`, { sessionId: codex.sessionId });
  assert.equal(deletion.warning, undefined);
  assert.deepEqual(await claudeFiles(), []);
  const log = await fs.readFile(path.join(root, 'client-invocations'), 'utf8');
  assert(log.endsWith(`codex/delete:${codex.session.nativeSessionId}\n`));
  assert((await fs.readdir(root, { recursive: true })).some(file =>
    path.basename(file) === `${claude.session.nativeSessionId}.jsonl`));
  console.log('PASS: CCR model discovery, key usage, bidirectional client switching, recovery and native cleanup');
} finally {
  streamAbort.abort();
  if (child && child.exitCode == null) { child.kill('SIGTERM'); await once(child, 'exit'); }
  gateway.close();
  await fs.rm(root, { recursive: true, force: true });
}
