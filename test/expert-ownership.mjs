import assert from 'node:assert/strict';
import { createExpertSessions } from '../server/application/sessions/expert-sessions.mjs';
import { createExpertJobs } from '../server/application/tasks/expert-jobs.mjs';
import { createSessionOperations } from '../server/foundation/operations.mjs';
import { createSessionRunner } from '../server/foundation/task-runner.mjs';
import { UnconfirmedResultError } from '../shared/contracts/errors.js';

const profile = { id: 'p', name: '团队' };
const instances = new Map([[profile.id, profile]]);
const entries = ['a', 'b', 'c'].map(sessionId => ({ sessionId, title: sessionId, events: [], trustAllTools: true }));
const [main, replacement, worker] = entries;
const conversations = new Map([['p', new Map(entries.map(entry => [entry.sessionId, entry]))]]);
const runner = createSessionRunner();
const lifecycle = { ...createSessionOperations({ validate() {} }), sessionBusy: runner.busy };
let failSave = false;
async function saveConversations() {
  if (failSave) throw new Error('checkpoint failed');
}
const published = [];
const sessions = createExpertSessions({
  instances, conversations, lifecycle, saveConversations, publishProfile() {}, publishMain: value => published.push(value),
});
const started = Promise.withResolvers(), turn = Promise.withResolvers();
const jobs = createExpertJobs({
  sessions, conversations, lifecycle, runner, startAcp() {}, saveConversations, requestIdle() {},
  prompt(target, sid, { requestId }) {
    return runner.start(target.id, sid, 'prompt', () => {
      started.resolve();
      return turn.promise;
    }, { taskId: requestId });
  },
  async cancelTask(id, sid, taskId) {
    assert.equal(runner.get(id, sid, taskId).status, 'running');
    turn.reject(new UnconfirmedResultError(new Error('connection lost')));
  },
});
const assign = entry => sessions.configure('p', entry, { mainBot: true }, jobs);
await assign(main);
const grant = { generation: sessions.generation() };
failSave = true;
await assert.rejects(assign(replacement), /checkpoint failed/);
assert.equal(sessions.mainBot().sessionId, main.sessionId);
assert.equal(published.length, 1);
assert.equal(lifecycle.isLocked('p'), false);
failSave = false;
const { jobId } = await jobs.command('p', main, { action: 'start', role: 'c', text: '任务' });
await started.promise;
assert.equal(jobs.snapshot(worker).status, runner.get('p', 'c', jobId).status);
await assert.rejects(assign(worker), /专家任务/);
await jobs.command('p', main, { action: 'cancel', jobId });
await jobs.settle();
assert.equal(jobs.snapshot(worker).status, 'unconfirmed');
assert.equal(jobs.has(worker), false);
const enqueue = (text, owner) => jobs.command('p', main, { action: 'queue', role: 'c', text }, owner);
const first = await enqueue('本轮委派', grant);
const second = await enqueue('面板委派');
jobs.endTurn(grant);
assert.equal((await jobs.command('p', main, { action: 'wait', jobId: first.jobId })).status, 'cancelled');
assert.deepEqual(worker.expertQueue.map(row => row.jobId), [second.jobId]);
assert.equal((await jobs.command('p', main, { action: 'status', jobId: second.jobId })).position, 1);
await assign(replacement);
assert.equal(worker.expertQueue, undefined);
assert.equal(jobs.has(worker), false);
await assign(main);
await assert.rejects(jobs.command('p', main, { action: 'list' }, grant), /失效/);
assert.deepEqual(published.map(value => value.sessionId), ['a', 'b', 'a']);
console.log('PASS: manager rollback, same-profile locks, expired grants and unconfirmed cancellation');
