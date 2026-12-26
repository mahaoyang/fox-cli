import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createTaskLaunchEndpoint } from '../server/infrastructure/durable-tasks/endpoint.mjs';
import assert from 'node:assert/strict';
import { createSessionRunner } from '../server/foundation/task-runner.mjs';
import { createSessionOperations } from '../server/foundation/operations.mjs';
import { createExpertBridge } from '../server/application/tasks/expert-bridge.mjs';
import { createExpertSessions } from '../server/application/sessions/expert-sessions.mjs';
import { createExpertJobs } from '../server/application/tasks/expert-jobs.mjs';

const main = { sessionId: 'm', title: '管家', mainBot: true, trustAllTools: true };
const worker = { sessionId: 'w', title: '剪辑', trustAllTools: true, events: [] };
const profile = { id: 'p', name: '制作' };
const instances = new Map([['p', profile]]);
const rows = new Map([['m', main], ['w', worker]]);
const conversations = new Map([['p', rows]]);
const runner = createSessionRunner();
const lifecycle = { ...createSessionOperations({ validate() {} }), sessionBusy: runner.busy };
const sessions = createExpertSessions({ instances, conversations, lifecycle });
const cancellingPrompts = new Set(), promptKey = (id, sid) => id + ':' + sid;
let prompt;
const cancelled = [];
const jobs = createExpertJobs({
  sessions, conversations, runner, lifecycle, cancellingPrompts, promptKey,
  activePrompt: entry => entry === worker ? prompt : entry.live,
  async cancelTask(id, sid, taskId) {
    cancelled.push({ id, sid, taskId });
    cancellingPrompts.add(promptKey(id, sid));
  },
});
const bridge = createExpertBridge({ sessions, jobs, cancellingPrompts, promptKey, createEndpoint: createTaskLaunchEndpoint });
const open = () => bridge.open(profile, main, 'turn', { nativeExpertTool: true });
const call = input => bridge.call('p', 'm', input, new AbortController().signal);
const stop = { action: 'cancel', expertId: 'p/w', jobId: 'one' };
const tasks = async () => (await call({ action: 'tasks' }))[0].tasks;
const first = Promise.withResolvers(), second = Promise.withResolvers();

runner.start('p', 'w', 'prompt', () => first.promise, { taskId: 'one' });
prompt = { text: '独立消息', offset: 0 };
let turn = await open();
assert.equal((await tasks())[0].cancelPolicy, 'independent');
assert.equal((await tasks())[0].canCancel, true);
assert.equal((await call({ action: 'list' }))[0].canStart, false);
await assert.rejects(jobs.command('p', main, { ...stop, authorized: true }), /不属于/);
await assert.rejects(call({ ...stop, expertId: 'p/m' }), /唯一/);
await assert.rejects(call({ ...stop, jobId: undefined }), /jobId/);
await assert.rejects(call({ ...stop, jobId: 'two' }), /变化/);
await assert.rejects(call({ ...stop, action: 'steer', text: '打断' }), /尚未就绪/);
worker.trustAllTools = false;
await assert.rejects(call(stop), /跳过审核/);
worker.trustAllTools = true;
rows.set('duplicate', { ...worker, sessionId: 'duplicate' });
assert.equal((await tasks())[0].canCancel, true);
rows.delete('duplicate');
first.resolve();
await runner.wait('p', 'w');
runner.start('p', 'w', 'prompt', () => second.promise, { taskId: 'two' });
prompt = { text: '下一条', offset: 0 };
await assert.rejects(call(stop), /变化/);
const next = { ...stop, jobId: 'two' };
await assert.rejects(call(next), /变化/);
assert.equal((await tasks())[0].canCancel, true);
const live = prompt;
prompt = { ...live };
await assert.rejects(call(next), /变化/);
prompt = live;
assert.deepEqual(cancelled, []);
const result = await call(next);
assert.equal(result.status, 'stopping');
const status = () => call({ action: 'status', jobId: 'two' });
assert.equal((await status()).status, 'stopping');
assert.equal((await tasks())[0].status, 'stopping');
await assert.rejects(call(next), /变化/);
assert.deepEqual(cancelled, [{ id: 'p', sid: 'w', taskId: 'two' }]);
second.resolve({ stopReason: 'cancelled' });
await runner.settle();
assert.equal((await status()).status, 'cancelled');
turn.dispose();
turn = await open();
await assert.rejects(status(), /不属于/);
await assert.rejects(call(next), /变化/);
assert.equal((await call({ action: 'list' }))[0].canStart, true);
turn.dispose();
// Different sessions can use the same local task id. Retain both receipts.
const others = ['left', 'right'].map(sessionId => ({ sessionId, title: '重名', trustAllTools: true,
  events: [], live: { offset: 0, text: '独立回复' }, finished: Promise.withResolvers() }));
for (const row of others) {
  rows.set(row.sessionId, row);
  runner.start('p', row.sessionId, 'prompt', () => row.finished.promise, { taskId: 'local' });
}
turn = await open();
assert.equal((await call({ action: 'tasks' })).length, 2);
for (const row of others) {
  const receipt = await call({ action: 'cancel', expertId: 'p/' + row.sessionId, jobId: 'local' });
  assert.equal(receipt.status, 'stopping');
}
await assert.rejects(call({ action: 'status', jobId: 'local' }), /expertId/);
others[0].finished.resolve({ stopReason: 'cancelled' });
await runner.wait('p', 'left');
const readReceipt = sid => call({ action: 'status', expertId: 'p/' + sid, jobId: 'local' });
assert.equal((await readReceipt('left')).status, 'cancelled');
assert.equal((await readReceipt('right')).status, 'stopping');
others[1].finished.resolve({ stopReason: 'cancelled' });
await runner.settle();
turn.dispose();
if (process.platform === 'linux') {
  cancellingPrompts.clear();
  const third = Promise.withResolvers();
  prompt = { text: '旧会话里的回复', offset: 0 };
  runner.start('p', 'w', 'prompt', () => third.promise, { taskId: 'three' });
  turn = await bridge.open(profile, main, 'legacy', { nativeExpertTool: false });
  const child = spawn('bash', ['-c', turn.text.split('\n').at(-1)]);
  let raw = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { raw += chunk; });
  child.stdin.end(JSON.stringify({ ...stop, jobId: 'three' }));
  assert.equal((await once(child, 'close'))[0], 0);
  assert.equal(JSON.parse(raw).status, 'stopping');
  assert.equal(cancelled.at(-1).taskId, 'three');
  third.resolve({ stopReason: 'cancelled' });
  await runner.settle();
  turn.dispose();
}
await bridge.close();
console.log('PASS: independent cancellation binds the current task to its current prompt');
