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
  activePrompt: entry => entry === worker && prompt,
  async cancelTask(id, sid, taskId) {
    cancelled.push({ id, sid, taskId });
    cancellingPrompts.add(promptKey(id, sid));
  },
});
const bridge = createExpertBridge({ sessions, jobs, cancellingPrompts, promptKey, createEndpoint: createTaskLaunchEndpoint });
const open = (message, grants) => bridge.open(profile, main, 'turn', { nativeExpertTool: true }, message, grants);
const call = input => bridge.call('p', 'm', input, new AbortController().signal);
const request = '请停止「剪辑」当前的回复。';
const stop = { action: 'cancel', expertId: 'p/w', jobId: 'one' };
const tasks = async () => (await call({ action: 'tasks' }))[0].tasks;
const first = Promise.withResolvers(), second = Promise.withResolvers();
const empty = bridge.permissions(main, request);
runner.start('p', 'w', 'prompt', () => first.promise, { taskId: 'one' });
prompt = { text: '独立消息', offset: 0 };
for (const text of ['停止所有回复', '是否停止剪辑的回复', '请停止「剪辑」当前的回复吗？', '不要停止剪辑的回复',
  '停止「剪辑」的后台任务', '示例：停止剪辑的任务', '停止剪辑的任务，等等', '停止剪辑的任务\n另外还有其他要求']) {
  const turn = await open(text);
  assert.equal((await tasks())[0].canCancel, false);
  await assert.rejects(call(stop), /不属于/);
  turn.dispose();
}
for (const text of ['停止 剪辑', '把剪辑停掉', '请帮我停止「剪辑」', '请取消剪辑的回复']) {
  const turn = await open(text);
  assert.equal((await tasks())[0].cancelPolicy, 'authorized');
  turn.dispose();
}
worker.title = 'fox cli';
assert.equal(bridge.permissions(main, '停止 fox cli').stop?.worker, worker);
worker.title = '剪辑';
for (const grants of [empty, bridge.permissions(main, request, true)]) {
  const turn = await open(request, grants);
  await assert.rejects(call(stop), /不属于/);
  turn.dispose();
}
let turn = await open(request);
assert.equal((await tasks())[0].canCancel, true);
assert.equal((await call({ action: 'list' }))[0].canStart, false);
await assert.rejects(jobs.command('p', main, { ...stop, authorized: true }), /不属于/);
await assert.rejects(call({ ...stop, expertId: 'p/m' }), /变化/);
await assert.rejects(call({ ...stop, jobId: 'two' }), /变化/);
await assert.rejects(call({ ...stop, action: 'steer', text: '打断' }), /尚未就绪/);
worker.trustAllTools = false;
await assert.rejects(call(stop), /变化/);
worker.trustAllTools = true;
worker.title = '已更名';
await assert.rejects(call(stop), /变化/);
worker.title = '剪辑';
rows.set('duplicate', { ...worker, sessionId: 'duplicate' });
await assert.rejects(call(stop), /变化/);
turn.dispose();
turn = await open(request);
await assert.rejects(call(stop), /不属于/);
turn.dispose();
turn = await open('停止「p/w」的独立回复');
assert.equal((await tasks())[0].canCancel, true);
rows.delete('duplicate');
const queued = { id: 'queued', text: request };
bridge.stageQueue('p', main, [queued]);
first.resolve();
await runner.wait('p', 'w');
runner.start('p', 'w', 'prompt', () => second.promise, { taskId: 'two' });
prompt = { text: '下一条', offset: 0 };
await assert.rejects(call(stop), /变化/);
const next = { ...stop, jobId: 'two' };
await assert.rejects(call(next), /变化/);
assert.equal((await tasks())[0].canCancel, false);
bridge.beginUserSteer('p', 'm', 'turn', request, queued)();
await assert.rejects(call(next), /变化/);
turn.dispose();
turn = await open('把剪辑的回复停掉');
assert.equal((await tasks())[0].canCancel, true);
const old = bridge.beginUserSteer('p', 'm', 'turn', request);
bridge.beginUserSteer('p', 'm', 'turn', '先别停')();
old();
await assert.rejects(call(next), /不属于/);
const fresh = { id: 'fresh', text: request };
bridge.stageQueue('p', main, [fresh]);
const accept = bridge.beginUserSteer('p', 'm', 'turn', request, fresh);
await assert.rejects(call(next), /不属于/);
accept();
assert.deepEqual(cancelled, []);
const result = await call(next);
assert.equal(result.status, 'stopping');
const status = () => call({ action: 'status', jobId: 'two' });
assert.equal((await status()).status, 'stopping');
assert.equal((await tasks())[0].status, 'stopping');
await assert.rejects(call(next), /不属于/);
assert.deepEqual(cancelled, [{ id: 'p', sid: 'w', taskId: 'two' }]);
second.resolve({ stopReason: 'cancelled' });
await runner.settle();
assert.equal((await status()).status, 'cancelled');
turn.dispose();
turn = await open(request);
await assert.rejects(status(), /不属于/);
await assert.rejects(call(next), /不属于/);
assert.equal((await call({ action: 'list' }))[0].canStart, true);
turn.dispose();
if (process.platform === 'linux') {
  cancellingPrompts.clear();
  const third = Promise.withResolvers();
  prompt = { text: '旧会话里的回复', offset: 0 };
  runner.start('p', 'w', 'prompt', () => third.promise, { taskId: 'three' });
  turn = await bridge.open(profile, main, 'legacy', { nativeExpertTool: false }, request);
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
console.log('PASS: explicit single-use cancellation binds the named independent reply to its current prompt');
