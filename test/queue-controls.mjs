import { createProviderTaskProtocol } from '../server/infrastructure/providers/task-protocol.mjs';
import { promptBlocks } from '../server/infrastructure/files/attachments.mjs';
import assert from 'node:assert/strict';
import { createQueueClient } from '../public/core/queue-client.js';
import { createTaskControlActions as createControl } from '../server/application/tasks/control-actions.mjs';
import { acceptTaskActivity } from '../public/modules/session-activity.js';

const createTaskControlActions = deps => createControl({ ...deps, providerTasks: createProviderTaskProtocol(deps) });

const item = { id: 'p' }, actions = [], reports = [];
let releaseSave;
const client = createQueueClient({
  api: async (_url, _method, data) => { actions.push(data.action); return data; },
  resources: { flush: () => new Promise(resolve => { releaseSave = resolve; }) },
  persist() {}, onSnapshot() {}, report: error => reports.push(error),
});
const resume = client.resume(item, 's');
await Promise.resolve(); await Promise.resolve();
const pause = client.pause(item, 's');
releaseSave(true); await Promise.all([resume, pause]);
assert.deepEqual(actions, ['pause'], 'stop invalidates a resume awaiting persistence');
const again = client.resume(item, 's');
await Promise.resolve(); await Promise.resolve();
releaseSave(false); await again;
assert.equal(reports.length, 1, 'save failure is visible and cannot enable the queue');
assert.deepEqual(actions, ['pause']);

for (const provider of ['kiro', 'codex']) {
  let supported = true, active = true, outcome = { queued: true };
  const control = createTaskControlActions({
    promptBlocks,
    initializations: { get: () => ({ agentCapabilities: { _meta: { fox: { extensionMethods: supported ? ['_session/steer'] : [] } } } }) },
    sessions: new Map([['p', 's']]), conversations: new Map([['p', new Map([['s', {}]])]]),
    hasActivePrompt: () => active, promptKey: (id, sid) => `${id}:${sid}`, cancellingPrompts: new Set(),
    rpc: async () => { if (outcome instanceof Error) throw outcome; return outcome; },
  });
  const submit = () => control({ operation: 'steer', id: 'p', item: { id: 'p', provider }, input: { sessionId: 's', text: '补充要求' } });
  assert.equal((await submit()).status, 200);
  supported = false;
  assert.equal((await submit()).value.code, 'steer_rejected');
  supported = true; active = false;
  assert.equal((await submit()).value.code, 'steer_rejected');
  active = true; outcome = { queued: false, retryable: true };
  assert.equal((await submit()).value.retryable, true);
  outcome = { queued: false };
  assert.equal((await submit()).value.retryable, false);
  outcome = Object.assign(new Error('CLI refused'), { rpcRejected: true });
  assert.equal((await submit()).value.code, 'steer_rejected');
  outcome = {};
  assert.equal((await submit()).value.code, 'steer_unconfirmed');
  outcome = new Error('Connection closed');
  await assert.rejects(submit, /Connection closed/, 'unknown acceptance must not permit duplicate delivery');
}
const activity = { localRequest: true, busy: true, replyPending: true, cancelRequested: true, serverTask: { taskId: 't' } };
acceptTaskActivity(activity, { taskId: 't', kind: 'prompt', status: 'cancelled' });
assert.equal(activity.busy, false);
assert.equal(activity.replyPending, false);
assert.equal(activity.cancelRequested, false, 'stop completes independently of the prompt HTTP response');
console.log('PASS: ordered queue controls, stop during save, save failure, Kiro/Codex rejection and uncertain delivery');

for (const kind of ['prompt', 'compact']) {
  let cancellations = 0;
  const cancel = createTaskControlActions({
    runner: { list: () => [{sessionId:'s',kind}] },
    queueService: { pause: () => { throw new Error('reply cancellation must not stop the queue'); } },
    compaction: { requestCancel: () => { cancellations++; } },
    sessions: new Map([['p','s']]), hasActivePrompt: () => true,
    promptKey: (id,sid) => `${id}:${sid}`, cancellingPrompts: new Set(),
    rpc: async () => { cancellations++; }, permissionRequests: new Map(),
  });
  const result = await cancel({operation:'cancel',id:'p',item:{provider:'codex'},input:{sessionId:'s'}});
  assert.equal(result.status,200);
  assert.ok(cancellations > 0);
}
console.log('PASS: stopping a reply or compaction leaves queue run/stop intent untouched');


// A slow cancellation acknowledgement must not settle a new task in the same session.
let activeTask = { sessionId: 's', taskId: 'first', kind: 'prompt' };
let rejectCancel, sent = 0, settled = 0;
const cancel = createTaskControlActions({
  runner: { list: () => [activeTask] },
  hasActivePrompt: () => true, promptKey: (id, sid) => `${id}:${sid}`,
  cancellingPrompts: new Set(), permissionRequests: new Map(),
  rpc: () => { sent++; return new Promise((_resolve, reject) => { rejectCancel = reject; }); },
  settleCancelledPrompt: () => { settled++; return true; },
});
const submitCancel = taskId => cancel({ operation: 'cancel', id: 'p', item: { provider: 'codex' }, input: { sessionId: 's', taskId } });
assert.equal((await submitCancel('obsolete')).value.code, 'task_changed');
assert.equal(sent, 0);
const pendingCancel = submitCancel('first');
activeTask = { sessionId: 's', taskId: 'next', kind: 'prompt' };
rejectCancel(new Error('old cancellation request failed'));
assert.equal((await pendingCancel).value.code, 'task_changed');
assert.equal(settled, 0);
