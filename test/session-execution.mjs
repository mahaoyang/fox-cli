import assert from 'node:assert/strict';
import { createSessionExecution } from '../server/application/tasks/session-execution.mjs';

const native = Promise.withResolvers();
const replies = [], queueChecks = [], cancelled = [];
let checkpoints = 0;
const execution = createSessionExecution({
  publish() {},
  publishReply: task => replies.push([task.kind, task.status]),
  checkpoint: () => checkpoints++,
  taskChanged(task) {
    if (task.status !== 'running') queueChecks.push(execution.hasActivePrompt(task.profileId, task.sessionId));
  },
  async cancel(id, sid, taskId) {
    cancelled.push([id, sid, taskId]);
    native.resolve({ stopReason: 'cancelled' });
    return { status: 200 };
  },
});
const { runner, trackProviderTurn, stopReply, activeSessionIds, cancellingPrompts, promptKey } = execution;
const compact = runner.start('account', 'a', 'compact', async () => ({}));
trackProviderTurn('account', 'a', native.promise, () => true);
assert.deepEqual(activeSessionIds('account'), []);
await compact.promise;
assert.deepEqual(queueChecks, [true], 'native continuation takes the slot before the queue checks it');
assert.deepEqual(activeSessionIds('account'), ['a']);
const next = runner.list('account')[0];
cancellingPrompts.add(promptKey('account', 'a'));
await stopReply('account', 'a');
assert.deepEqual(cancelled, [['account', 'a', next.taskId]]);
assert.deepEqual(queueChecks, [true, false]);
assert.deepEqual(replies, [['compact', 'running'], ['compact', 'succeeded'], ['prompt', 'running'], ['prompt', 'cancelled']]);
assert.equal(checkpoints, 1);
assert.equal(cancellingPrompts.size, 0);
assert.equal(runner.busy('account', 'a'), false);
console.log('PASS: native continuation takes priority over queue wakeup, cancellation targets its task and checkpoints once');
