import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createSessionOperations } from '../server/foundation/operations.mjs';
import { createBackendActions } from '../server/bootstrap/actions.mjs';
import { createTasksRoutes } from '../server/transport/tasks.mjs';
import { createSessionsRoutes } from '../server/transport/sessions.mjs';
import { createModelService } from '../server/application/tasks/model.mjs';
import { createTaskActions } from '../server/application/tasks/actions.mjs';
import { createProfileQueries } from '../server/application/queries/profiles.mjs';
const current = { id: 'p', settings: { model: 'current' }, provider: 'kiro' };
let locked = false, imported = false;
const actions = createBackendActions({ instances: new Map([['p', current]]), lifecycle: { isLocked: () => locked, isProfileLocked: () => locked }, importingProfiles: { has: () => imported } });
const view = await actions.profiles({ operation: 'get-defaults', id: 'p', item: { settings: 'forged' } });
assert.deepEqual(view.value.settings, current.settings, 'facade resolves its own current profile');
await assert.rejects(actions.profiles({ operation: 'get-defaults', id: 'missing' }), /不存在/);
locked = true;
await assert.rejects(actions.profiles({ operation: 'delete', id: 'p' }), /正在处理/);
await assert.rejects(actions.sessions({ operation: 'create', id: 'p' }), /正在处理/);
assert.equal((await actions.profiles({ operation: 'get-defaults', id: 'p' })).status, 200, 'queries remain available during lifecycle operations');
locked = false; imported = true;
await assert.rejects(actions.profiles({ operation: 'update', id: 'p' }), /正在导入/);

// A proxy update holds the account barrier throughout asynchronous validation.
let profileBusy = false;
const lifecycle = createSessionOperations({
  validate(_profileId, _sessionId, allowBusy) {
    if (profileBusy && !allowBusy) throw new Error('请先停止当前任务');
  },
});
let finishCheck, startCheck;
const checking = new Promise(resolve => { startCheck = resolve; });
const releaseCheck = new Promise(resolve => { finishCheck = resolve; });
const proxyItem = { ...current };
const proxyActions = createBackendActions({
  instances: new Map([['p', proxyItem]]), lifecycle, importingProfiles: new Set(),
  compactWaiters: new Map(), checkProxyConfig: async () => { startCheck(); await releaseCheck; },
  stopAcpAndWait: async () => {}, markDisconnected() {}, publish() {}, save() {}, sanitize: item => item,
});
const updating = proxyActions.profiles({ operation: 'update', id: 'p', input: { proxyUri: 'hy2://secret@example.com:443' } });
await Promise.race([checking, updating.then(() => assert.fail('proxy validation did not run'))]);
try {
  await assert.rejects(proxyActions.tasks({ operation: 'prompt', id: 'p', input: { sessionId: 's' } }), /配置正在处理/);
  assert.equal((await proxyActions.profiles({ operation: 'get-defaults', id: 'p' })).status, 200);
} finally { finishCheck(); }
assert.equal((await updating).status, 200);
assert.equal(lifecycle.isProfileLocked('p'), false);
profileBusy = true;
await assert.rejects(proxyActions.profiles({ operation: 'update', id: 'p', input: { apiKey: 'replacement' } }), /请先停止当前任务/);
await assert.rejects(proxyActions.profiles({ operation: 'update', id: 'p', input: { importPath: '/replacement' } }), /请先停止当前任务/);
assert.equal(lifecycle.isProfileLocked('p'), false);

// A use case can be invoked directly without creating a request or a server.
const taskActions = createTaskActions({ sessions: new Map([['p','s']]), promptService: { start: () => ({ promise: Promise.resolve({ stopReason: 'end_turn' }) }) } });
assert.deepEqual(await taskActions({ operation: 'prompt', id: 'p', item: current, input: { sessionId: 's', text: 'hello' } }), { status: 200, value: { result: { stopReason: 'end_turn' } } });

const reservedActions = createTaskActions({
  queueService: { busy: (id, sessionId) => id === 'p' && sessionId === 's' },
});
for (const operation of ['prompt', 'compact', 'model', 'mode']) {
  await assert.rejects(reservedActions({ operation, id: 'p', input: { sessionId: 's' } }), { code: 'session_busy', status: 409 });
}

const taskTargets = [];
const targetedActions = createTaskActions({
  promptService: { start: (_item, sessionId) => { taskTargets.push(sessionId); return { promise: Promise.resolve({}) }; } },
  compactService: { run: async (_item, sessionId) => { taskTargets.push(sessionId); return {}; } },
  modelService: { change: async (_item, sessionId) => { taskTargets.push(sessionId); return {}; } },
});
const taskRoute = createTasksRoutes({ execute: targetedActions });
async function submitTask(operation, input) {
  const req = Readable.from([Buffer.from(JSON.stringify(input))]);
  req.method = 'POST';
  await taskRoute({
    req, res: { writeHead() {}, end() {} }, url: new URL('http://localhost'),
    action: operation, id: 'p', item: current,
  });
}
await assert.rejects(submitTask('prompt', { text: 'legacy reply' }), { code: 'invalid_input' });
for (const operation of ['prompt', 'compact', 'model']) await submitTask(operation, { sessionId: 'a' });
await submitTask('model', { sessionId: null, value: 'account default' });
for (const operation of ['prompt', 'compact', 'model']) {
  await assert.rejects(targetedActions({ operation, id: 'p', item: current, input: {} }), { code: 'invalid_input' });
}
await assert.rejects(submitTask('prompt', { text: 'async reply', async: true }), { code: 'invalid_input' });
await assert.rejects(submitTask('compact', { jobId: 'job', async: true }), { code: 'invalid_input' });
await assert.rejects(submitTask('prompt', { text: 'deduplicated', requestId: 'request' }), { code: 'invalid_input' });
await assert.rejects(submitTask('model', { sessionId: '' }), { code: 'invalid_input' });
assert.deepEqual(taskTargets, ['a', 'a', 'a', null]);

const accountModel = createModelService({
  conversations: new Map(),
  providerSessions: { changeDefaultModel: () => assert.fail('a stale session must not change account defaults') },
});
await assert.rejects(accountModel.change({ id: 'p', provider: 'codex' }, 'removed', { value: 'new-model' }), /可用会话/);

const entry = { sessionId: 's' };
Object.defineProperty(entry, 'events', { enumerable: true, get() { throw Error('history was loaded by metadata query'); } });
const { profile } = createProfileQueries({ runtimes: { records: {} }, instanceHome: () => '/profile', loginProcesses: new Map(), acpProcesses: new Map(), sessions: new Map(), activeSessionIds: () => [], runner: { list: () => [] }, queues: () => null, conversations: new Map([['p', new Map([['s', entry]])]]), managedWorkspace: () => false });
assert.equal(profile(current).conversations[0].sessionId, 's');

// An unmatched route must not consume the body needed by the next route.
const calls = [];
const route = createSessionsRoutes({ execute: async request => { calls.push(request); return { status: 201, value: { ok: true } }; } });
const req = Readable.from([Buffer.from(JSON.stringify({ sessionId: 's', text: 'hello' }))]); req.method = 'POST';
let status, response;
const res = { writeHead: value => { status = value; }, end: value => { response = JSON.parse(value); } };
await route({ req, res, url: new URL('http://localhost'), id: 'p', action: 'unmatched' });
assert.equal(req.readableEnded, false);
await route({ req, res, url: new URL('http://localhost'), id: 'p', action: 'sessions' });
assert.equal(calls.length, 1); assert.equal(calls[0].operation, 'create');
assert.equal(calls[0].input.text, 'hello');
assert.equal('req' in calls[0], false); assert.equal('res' in calls[0], false);
assert.equal(status, 201); assert.deepEqual(response, { ok: true });
console.log('PASS: direct use cases, facade concurrency guards, current-state resolution, metadata-only projection and transport/body separation');
