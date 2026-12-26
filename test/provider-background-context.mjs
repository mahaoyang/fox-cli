import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { agentFeatureMethod, resolveAgentCapabilities } from '../shared/policies/agent-features.js';
import { applySessionOptions } from '../shared/policies/config-options.js';
import { createProviderTaskProtocol } from '../server/infrastructure/providers/task-protocol.mjs';
import { createCodexAdapter } from '../server/infrastructure/providers/codex.mjs';
import { configureAntigravitySessions } from '../server/infrastructure/providers/antigravity.mjs';
import { createSessionProcesses } from '../server/infrastructure/processes/sessions.mjs';
import { createTaskMcpEndpoint } from '../server/infrastructure/durable-tasks/mcp.mjs';
import { createModelService } from '../server/application/tasks/model.mjs';
import { switchMountDelivery } from '../server/domain/session-mounts.mjs';

const init = { agentCapabilities: {
  promptCapabilities: { image: true }, loadSession: true,
  _meta: { fox: { extensionMethods: ['session/compact', 'account/usage', '_session/steer', '_kiro/session/compact'] } },
} };
const withModel = (currentValue, extra = {}, promptCapabilities) => ({
  configOptions: [{ id: 'model', currentValue, options: [{ value: currentValue, _meta: { fox: { promptCapabilities } } }] }],
  ...extra,
});
const agy = resolveAgentCapabilities(init, 'antigravity', withModel('claude-sonnet-5-5', { foxBackgroundTool: true }));
assert.equal(agy.client, 'antigravity');
assert.equal(agy.backgroundLaunch, 'provider-tool');
assert.equal(agy.account.usageSource, 'local-command');
assert.equal(agy.prompt.provider, 'antigravity');
const kiro = resolveAgentCapabilities(init, 'kiro', withModel('claude-sonnet-5-5'));
assert.equal(kiro.client, 'kiro');
assert.equal(kiro.backgroundLaunch, 'inline');
assert.equal(kiro.operations.compact, '_kiro/session/compact');
assert.equal(resolveAgentCapabilities(init, 'kiro', withModel('gpt-test')).operations.compact, kiro.operations.compact);

const ccrCodex = withModel('custom-model-name', { executionClient: 'codex', foxBackgroundTool: true });
const ccrClaude = withModel('custom-model-name', { executionClient: 'claude', foxBackgroundTool: true });
assert.equal(resolveAgentCapabilities(init, 'ccr', ccrCodex).prompt.provider, 'codex');
assert.equal(resolveAgentCapabilities(init, 'ccr', ccrCodex).account.usageSource, 'gateway');
assert.equal(agentFeatureMethod(init, 'steer', 'ccr', ccrCodex), '_session/steer');
assert.equal(agentFeatureMethod(init, 'steer', 'ccr', ccrClaude), '_session/steer');
assert.equal(agentFeatureMethod(init, 'steer', 'ccr', withModel('claude-opus')), '_session/steer');
assert.equal(agentFeatureMethod(init, 'steer', 'ccr', withModel('gpt-test')), '_session/steer');
assert.equal(agentFeatureMethod(init, 'steer', 'ccr'), undefined);
const advertisedAlias = { configOptions: [{ id: 'model', currentValue: 'alias', options: [
  { value: 'alias', _meta: { fox: { executionClient: 'claude' } } },
] }] };
assert.equal(resolveAgentCapabilities(init, 'ccr', advertisedAlias).client, 'claude');
assert.equal(resolveAgentCapabilities(init, 'antigravity', advertisedAlias).client, 'antigravity');
assert.equal(resolveAgentCapabilities(init, 'ccr', ccrClaude).backgroundLaunch, undefined);
const narrowed = withModel('text-only', {}, { image: false, audio: true });
assert.deepEqual(resolveAgentCapabilities(init, 'antigravity', narrowed).prompt,
  { provider: 'antigravity', image: false, audio: false, embeddedContext: false });
assert.equal(resolveAgentCapabilities({}, 'codex', withModel('test', {}, { image: true })).prompt.image, false);

const actions = [];
const tasks = createProviderTaskProtocol({ rpc: (...args) => actions.push(['request', ...args]), notify: (...args) => actions.push(['notify', ...args]) });
tasks.cancel({ provider: 'ccr' }, 'p', 'same-session', { session: ccrCodex });
tasks.cancel({ provider: 'ccr' }, 'p', 'same-session', { session: ccrClaude });
assert.deepEqual(actions.map(action => action[0]), ['request', 'notify']);
const image = [{ type: 'image', mimeType: 'image/png', data: 'mock' }];
assert.equal(tasks.steerPayload({ provider: 'ccr' }, { session: ccrCodex, prompt: image }).prompt, image);
assert.equal(tasks.steerPayload({ provider: 'antigravity' }, { session: withModel('claude-sonnet-5-5'), prompt: image }), null);
const switching = { ...ccrClaude, nativeSessionId: 'claude-thread' };
applySessionOptions(switching, { ...ccrCodex, nativeSessionId: 'codex-thread', ccrThreads: { claude: 'claude-thread', codex: 'codex-thread' } });
assert.equal(switching.nativeSessionId, 'codex-thread');
assert.equal(agentFeatureMethod(init, 'steer', 'ccr', switching), '_session/steer');
const switchedEntry = {
  session: { ...ccrClaude, configOptions: [{ id: 'model', currentValue: 'claude-test', options: [{ value: 'codex-test' }] }] },
  workState: { mounts: { selectedTools: ['local-test'], injectedTools: ['local-test'] } },
  settings: {},
};
const modelService = createModelService({
  runner: { start: (_profile, _sid, _kind, run) => ({ promise: run() }) },
  conversations: new Map([['relay', new Map([['same-session', switchedEntry]])]]),
  lifecycle: { isLocked: () => false },
  providerSessions: {
    refreshModelOptions() {},
    setOption(item, entry, configId, value) {
      if (value === 'blocked') throw Object.assign(new Error('拒绝切换'), { rpcRejected: true });
      return { result: ccrCodex };
    },
  },
  saveConversations() {},
});
await modelService.change({ id: 'relay', provider: 'ccr' }, 'same-session', { value: 'codex-test' });
const previousModel = switchedEntry.settings.model;
switchedEntry.session.configOptions = [{ id: 'model', options: [{ value: 'blocked' }] }];
await assert.rejects(modelService.change({ id: 'relay', provider: 'ccr' }, 'same-session', { value: 'blocked' }),
  { code: 'model_option_rejected', status: 409 });
assert.equal(switchedEntry.settings.model, previousModel);
assert.equal(switchedEntry.workState.mounts.pendingRefresh.tools, true);
assert.deepEqual(switchedEntry.workState.mounts.injectedTools, []);
switchedEntry.workState.mounts.selectedTools = [];
switchMountDelivery(switchedEntry, 'codex', undefined, 'claude', undefined);
assert.deepEqual(switchedEntry.workState.mounts.selectedTools, []);
assert.deepEqual(switchedEntry.workState.mounts.injectedTools, ['local-test'], 'the returning thread still needs its removal notice');

const agyUpdates = [];
const agyCalls = [];
const agyResult = { stopReason: 'end_turn', usage: {
  inputTokens: 150, outputTokens: 20, thoughtTokens: 10, cachedReadTokens: 40, cachedWriteTokens: 4,
} };
const agyAdapter = { async call(method, params) { agyCalls.push([method, params]); return agyResult; } };
configureAntigravitySessions(agyAdapter, {
  context: () => ({ used: 300, size: 1000, percentage: 30 }),
  emit: packet => agyUpdates.push(packet),
});
assert.equal(await agyAdapter.call('session/prompt', { sessionId: 'agy' }), agyResult);
assert.deepEqual(agyUpdates[0].update._meta.fox.context, {
  used: 300, size: 1000, percentage: 30, source: 'antigravity',
  turnUsage: { input: 150, output: 20, reasoning: 10, cacheRead: 40, cacheWrite: 4 },
});
assert.deepEqual(await agyAdapter.call('session/compact', { sessionId: 'agy' }), { confirmationMissing: 'Antigravity未报告结果' });
agyResult.compacted = true;
assert.deepEqual(await agyAdapter.call('session/compact', { sessionId: 'agy' }), { compacted: true });
assert.equal(agyCalls[1][1].prompt[0].text, '/compact');
assert.equal(agyUpdates.length, 1);

const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-provider-context-'));
const options = { cwd, _meta: { kiro: { policyPreset: ['allow-all'] } } };
let codex, pool;
const launched = [];
let scope;
const mcp = createTaskMcpEndpoint(async (actual, declaration, authorized) => {
  assert.equal(actual, scope);
  assert(authorized());
  return { receipt: declaration.title };
});
try {
  const logs = path.join(cwd, '.gemini', 'antigravity-cli', 'brain', 'test-session', '.system_generated', 'logs');
  await fs.mkdir(logs, { recursive: true });
  const transcript = path.join(logs, 'transcript_full.jsonl');
  const command = JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>\n/compact\n</USER_REQUEST>' }) + '\n';
  const done = JSON.stringify({ type: 'CHECKPOINT', source: 'SYSTEM', status: 'DONE' }) + '\n';
  await fs.writeFile(transcript, command + done);
  const started = Promise.withResolvers();
  let signalStart = false;
  const adapter = { async call() { if (signalStart) started.resolve(); return { stopReason: 'end_turn' }; } };
  configureAntigravitySessions(adapter, { home: cwd });
  const compact = () => adapter.call('session/compact', { sessionId: 'test-session' });
  assert.equal((await compact()).confirmationMissing, 'Antigravity未报告结果', 'old checkpoint is not reused');
  signalStart = true;
  const delayed = compact();
  await started.promise;
  const secondWindow = { async call() { assert.fail('duplicate compact sent'); } };
  configureAntigravitySessions(secondWindow, { home: cwd });
  const duplicate = secondWindow.call('session/compact', { sessionId: 'test-session' });
  await new Promise(resolve => setTimeout(resolve, 100));
  await fs.appendFile(transcript, command + done);
  assert.deepEqual(await delayed, { compacted: true });
  assert.deepEqual(await duplicate, { compacted: true });
  const overlapping = { async call() {
    await fs.appendFile(transcript, command + done + command);
    return { stopReason: 'end_turn' };
  } };
  configureAntigravitySessions(overlapping, { home: cwd });
  assert.equal((await overlapping.call('session/compact', { sessionId: 'test-session' })).confirmationMissing,
    'Antigravity未报告结果', 'ambiguous transcript cannot confirm a particular command');

  const rotated = { async call() {
    await fs.rename(transcript, transcript + '.old');
    await fs.copyFile(transcript + '.old', transcript);
    await fs.appendFile(transcript, command + done);
    return { stopReason: 'end_turn' };
  } };
  configureAntigravitySessions(rotated, { home: cwd });
  assert.equal((await rotated.call('session/compact', { sessionId: 'test-session' })).confirmationMissing,
    'Antigravity未报告结果', 'a replacement transcript cannot confirm the original command');

  const emitted = [];
  const startCodex = () => createCodexAdapter(spawn(process.execPath, [path.resolve('test/fixtures/codex.mjs')], {
    cwd, env: { ...process.env, CODEX_HOME: cwd, FOX_FIXTURE_CONTEXT: '1', FOX_FIXTURE_DUPLICATE_USAGE: '1' },
  }), {
    cwd, emit: packet => emitted.push(packet), permission() {}, trustSession: () => true,
    startBackgroundTask: async (id, args, signal) => {
      signal.throwIfAborted();
      launched.push({ id, args });
      return { receipt: args.title };
    },
  });
  codex = startCodex();
  await codex.call('initialize');
  const session = await codex.call('session/new', options);
  assert(session.foxBackgroundTool);
  await codex.call('session/prompt', { sessionId: session.sessionId, prompt: [{ type: 'text', text: 'hello' }] });
  const { context } = await codex.call('session/context', { sessionId: session.sessionId });
  assert.equal(context.used, 22560);
  assert.equal(context.turnUsage.requests, 1);
  assert.equal(context.requestUsage.uncachedInput, 1000);
  assert.equal(context.requestUsage.cacheRead, 19000);
  const summaryCount = () => emitted.filter(packet => packet.update._meta?.fox?.kind === 'summarization_completed').length;
  assert.equal((await codex.call('session/prompt', { sessionId: session.sessionId, prompt: [{ type: 'text', text: 'auto compact once' }] })).compacted, true);
  assert.equal(summaryCount(), 1);
  codex.kill();
  codex = startCodex();
  await codex.call('initialize');
  const resumed = await codex.call('session/load', { ...session, ...options, skipHistory: true });
  assert(resumed.foxBackgroundTool);
  await codex.call('session/prompt', { sessionId: session.sessionId, prompt: [{ type: 'text', text: 'register test task' }] });
  assert.equal(launched[0].id, session.sessionId);
  assert.equal(launched[0].args.toolId, 'test-tool');
  assert(emitted.some(packet => packet.update.content?.text === '{"receipt":"Test task"}'));

  const mock = `
    import { createInterface } from 'node:readline';
    const send = packet => console.log(JSON.stringify({ jsonrpc: '2.0', ...packet }));
    createInterface({ input: process.stdin }).on('line', async line => {
      const { id, method, params } = JSON.parse(line);
      if (method === 'initialize') return send({ id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} }, mcpCapabilities: { http: true } } } });
      if (method === 'session/load') return send({ id, error: { code: -32601, message: 'unexpected replay' } });
      if (method === 'session/resume') return send({ id, result: { sessionId: params.sessionId, toolServer: params.mcpServers[0] } });
      if (method === 'session/prompt') {
        send({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'compaction_update', id: 'c', status: 'completed' } } });
        return send({ id, result: { stopReason: 'end_turn' } });
      }
      send({ id, result: {} });
    });
  `;
  pool = createSessionProcesses({
    spawn: () => spawn(process.execPath, ['--input-type=module', '-e', mock]),
    initialize: { protocolVersion: 2 }, preferResume: true, dispatch() {}, retired() {}, log() {},
    async prepareSession(params) {
      const grant = await mcp.grant(() => scope);
      return { params: { ...params, mcpServers: [grant.server] }, attach() {}, dispose: grant.dispose };
    },
  });
  const agy = await pool.call('session/load', { sessionId: 'agy-test', cwd, skipHistory: true });
  assert.equal(pool.sessionInitialization('agy-test').agentCapabilities.mcpCapabilities.http, true);
  assert(agy.foxBackgroundTool);
  const server = agy.toolServer;
  const request = async (method, params = {}, options = {}) => {
    const headers = Object.fromEntries(server.headers.map(({ name, value }) => [name, value]));
    return fetch(server.url, { method: 'POST', headers: { ...headers, ...options.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  };
  const [taskTool] = (await (await request('tools/list')).json()).result.tools;
  assert.equal(taskTool.name, 'start_background_task');
  assert.match(taskTool.description, /background for ASR transcription.*asr\.py.*Whisper.*wrappers.*later steps/);
  assert.match(taskTool.description, /reading existing transcripts.*foreground.*ASR use kind job/);
  assert.match(taskTool.description, /long FFmpeg jobs.*Remotion Studio.*foreground/);
  assert.match(taskTool.description, /noninteractive packaging.*wails build.*electron-builder.*electron-forge.*scripts wrapping/);
  assert.match(taskTool.description, /interactive commands, help, version checks.*foreground/);
  const declaration = { name: 'start_background_task', arguments: { title: 'ACP job' } };
  assert((await (await request('tools/call', declaration)).json()).result.isError);
  scope = {};
  assert.equal((await (await request('tools/call', declaration)).json()).result.content[0].text, '{"receipt":"ACP job"}');
  assert.equal((await request('tools/list', {}, { headers: { Origin: 'https://example.test' } })).status, 403);
  assert.equal((await pool.call('session/prompt', { sessionId: 'agy-test', prompt: [] })).compacted, true);
  await pool.call('session/close', { sessionId: 'agy-test' });
  assert.equal(pool.sessionInitialization('agy-test'), undefined);
  assert.equal((await request('tools/list')).status, 403);
  console.log('PASS: Codex deferred task persists on resume and reports cache usage; ACP resume, compaction and scoped MCP admission');
} finally {
  codex?.kill();
  pool?.kill();
  await mcp.close();
  await fs.rm(cwd, { recursive: true, force: true });
}
