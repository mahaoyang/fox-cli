import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { createSessionRunner } from '../server/foundation/task-runner.mjs';
import { createQueueService } from '../server/application/queues/controller.mjs';
import { createSessionEditActions } from '../server/application/sessions/edit-actions.mjs';
import { mergeQueue } from '../shared/policies/queue.js';
const operations = [], events = [];
let queue, release, cancelled = false, compactError = false, compactStatus = 'completed';
const runner = createSessionRunner({ onChange: task => queue?.taskChanged(task) });
const item = { id: 'p', provider: 'kiro' }, entry = { sessionId: 's', workState: { queue: [{ id: 'c', kind: 'compact', text: '自动压缩' }, { id: 'a', text: 'first' }, { id: 'b', text: 'second' }] } };
const conversations = new Map([['p', new Map([['s', entry]])]]);
queue = createQueueService({
  runner, instances: new Map([['p', item]]), conversations, lifecycle: { isLocked: () => false },
  initializations: new Map([['p', { agentCapabilities: { _meta: { fox: { extensionMethods: ['compact'] } } } }]]), operation: () => 'compact', saveConversations() {}, publish: (...args) => events.push(args),
  modelService: { change: async () => {} },
  compactService: { run: () => runner.start('p', 's', 'compact', async () => { operations.push('compact'); if (compactError) throw new Error('RPC timeout'); entry.workState.compactionBlocked = true; return { status: compactStatus }; }).promise },
  promptService: { start: (_item, sid, data) => runner.start('p', sid, 'prompt', async () => { data.onAccepted?.(); operations.push(data.text); return { stopReason: cancelled ? 'cancelled' : 'end_turn' }; }) },
});
const active = runner.start('p', 's', 'prompt', () => new Promise(resolve => { release = resolve; }));
await setImmediate();
queue.resume('p', 's'); queue.resume('p', 's');
assert.deepEqual(operations, [], 'queue cannot interrupt a running reply');
release({ stopReason: 'end_turn' }); await active.promise;
for (let n = 0; n < 30 && entry.workState.queue.length; n++) await setImmediate();
assert.deepEqual(operations, ['compact', 'first', 'second']);
await setImmediate();
assert.equal(queue.busy('p'), false);
assert.deepEqual(entry.workState.queueConsumed, ['c', 'a', 'b']);
assert.deepEqual(mergeQueue([], [{ id: 'a', text: 'stale' }], [], entry.workState.queueConsumed), [], 'late save cannot replay consumed entry');
assert.deepEqual(mergeQueue([{ id: 'x', text: 'old' }], [{ id: 'x', text: 'edited' }], [{ id: 'x', text: 'old' }, { id: 'y', text: 'other window' }]), [{ id: 'x', text: 'edited' }, { id: 'y', text: 'other window' }]);
cancelled = true;
entry.workState.queue = [{ id: 'd', text: 'cancel me' }, { id: 'e', text: 'must remain' }];
queue.resume('p', 's');
for (let n = 0; n < 10; n++) await setImmediate();
assert.deepEqual(entry.workState.queue.map(e => e.text), ['must remain']);
assert.equal(queue.snapshot('p', 's').enabled, false);
assert.ok(events.some(([, type]) => type === 'queue'));
// A queued compression must suppress another automatic compression before the next prompt.
entry.workState = { queue: [{ id: 'compact-again', kind: 'compact', text: '压缩' }, { id: 'after', text: 'after compact' }], autoCompact: true };
queue.resume('p', 's');
for (let n = 0; n < 30; n++) await setImmediate();
assert.deepEqual(operations.slice(-2), ['compact', 'after compact']);
assert.deepEqual(entry.workState.queue, [], 'accepted messages leave the queue');
// Automatic compression belongs to composer edits, never to dequeue/send.
cancelled = false;
entry.workState = { queue: [{ id: 'send-only', text: 'send without editing' }], autoCompact: true, threshold: 1, compactionBlocked: false };
queue.resume('p', 's');
for (let n = 0; n < 30; n++) await setImmediate();
assert.equal(operations.at(-1), 'send without editing');
assert.deepEqual(entry.workState.queue, [], 'send must not require a context RPC or start automatic compression');
console.log('PASS: server-owned FIFO, priority compression, non-interruption, deduplication, stale-save protection and cancellation pause');

for (const outcome of ['failed', 'unconfirmed', 'throw', 'cancelled']) {
 compactError = outcome === 'throw'; compactStatus = outcome;
 entry.workState = { queue: [{id:'compact-'+outcome,kind:'compact',text:'/compact'}, {id:'after-'+outcome,text:'after '+outcome}] };
 queue.resume('p','s');
 for (let n=0;n<30;n++) await setImmediate();
 assert.deepEqual(entry.workState.queue.map(value=>value.text), outcome === 'cancelled' ? ['after cancelled'] : [], outcome);
 assert.equal(queue.snapshot('p','s').enabled,false);
 if (outcome !== 'cancelled') assert.equal(operations.at(-1),'after '+outcome);
}
assert.ok(entry.events.some(packet => packet.update?.sessionUpdate === 'fox_compaction' && packet.update.error === 'RPC timeout'), 'failed compaction remains visible in history without blocking the queue');
console.log('PASS: failed, unconfirmed and rejected compaction release queue; cancellation pauses');

// Idle is not a pause. A real pause is retained even without queued work and
// survives a reconnect snapshot; an explicit resume clears it.
assert.equal(queue.snapshot('p', 's').pauseReason, 'user');
entry.workState.queue = [];
queue.pause('p', 's');
assert.equal(queue.list('p')[0].pauseReason, 'user');
queue.resume('p', 's');
for (let n = 0; n < 5; n++) await setImmediate();
assert.equal(queue.snapshot('p', 's').enabled, false);
assert.equal(queue.snapshot('p', 's').pauseReason, null, 'empty drain is idle, not paused');

// A new enqueue/resume while the previous drain is saving its final snapshot
// must retain the same controller and consume the new work.
compactStatus = 'completed';
entry.workState.queue = [{ id: 'late-compact', kind: 'compact', text: '/compact' }, { id: 'late-prompt', text: 'after idle compression' }];
queue.resume('p', 's');
for (let n = 0; n < 30; n++) await setImmediate();
assert.deepEqual(entry.workState.queue, []);
assert.equal(operations.at(-1), 'after idle compression');
assert.equal(queue.snapshot('p', 's').pauseReason, null);
console.log('PASS: explicit pause survives empty queue; idle compression automatically hands off to prompts');

let finishSave, deferSave = true, raceQueue;
const raceEntry = { sessionId: 'r', workState: { queue: [] } };
const raceRunner = createSessionRunner({ onChange: task => raceQueue?.taskChanged(task) });
raceQueue = createQueueService({
  runner: raceRunner, instances: new Map([['p', item]]),
  conversations: new Map([['p', new Map([['r', raceEntry]])]]),
  lifecycle: { isLocked: () => false }, publish() {},
  saveConversations: () => deferSave ? new Promise(resolve => { finishSave = resolve; }) : Promise.resolve(),
  promptService: { start: (_item, sid, data) => raceRunner.start('p', sid, 'prompt', async () => {
    data.onAccepted(); return { stopReason: 'end_turn' };
  }) },
});
raceQueue.resume('p', 'r');
await setImmediate();
assert.equal(typeof finishSave, 'function');
raceEntry.workState.queue.push({ id: 'during-save', text: 'new message' });
deferSave = false;
raceQueue.resume('p', 'r');
finishSave();
for (let n = 0; n < 20; n++) await setImmediate();
assert.deepEqual(raceEntry.workState.queueConsumed, ['during-save']);
assert.equal(raceQueue.snapshot('p', 'r').enabled, false);
raceQueue.pause('p', 'r');
raceQueue.pause('p', 'r', 'editing');
assert.equal(raceQueue.snapshot('p', 'r').pauseReason, 'user', 'editing cannot replace an existing stop');
console.log('PASS: resume during final persistence retains queue ownership and consumes new work');

// Automatic compaction rate limits are skipped once, while manual compaction
// remains available for explicit recovery. Neither path retries automatically.
for (const autoCompact of [true, false]) {
 compactError = false; compactStatus = 'failed';
 const limitedRunner = createSessionRunner();
 const limitedEntry = { sessionId: 's', workState: { queue: [{ id: 'limit', kind: 'compact', text: '/compact', autoCompact }, { id: 'next', text: 'next' }] } };
 let attempts = 0, prompts = 0;
 const limitedQueue = createQueueService({
  runner: limitedRunner, instances: new Map([['p', item]]), conversations: new Map([['p', new Map([['s', limitedEntry]])]]),
  lifecycle: { isLocked: () => false }, saveConversations() {}, publish() {},
  compactService: { run: async () => { attempts++; throw new Error('rate limit'); } },
  promptService: { start: () => ({ promise: Promise.resolve((prompts++, { stopReason: 'end_turn' })) }) },
 });
 limitedQueue.resume('p', 's');
 for (let n = 0; n < 20; n++) await setImmediate();
 assert.equal(attempts, 1);
 assert.equal(prompts, autoCompact ? 1 : 0);
 assert.equal(limitedEntry.workState.queue.length, autoCompact ? 0 : 2);
}
console.log('PASS: automatic compaction throttling skips once; manual throttling pauses without retries');

// In-flight work is reserved outside the pending queue. Priority work cannot
// reorder it, and a rejection restores it before the remaining pending work.
{
  let service, finish, rejectCurrent;
  const seen = [];
  const profile = { id: 'reserved', provider: 'kiro' };
  const conversation = { workState: { queue: [{ id: 'running', text: 'current' }, { id: 'later', text: 'later' }] } };
  const execution = createSessionRunner({ onChange: task => service?.taskChanged(task) });
  service = createQueueService({ runner: execution, instances: new Map([[profile.id, profile]]), conversations: new Map([[profile.id, new Map([['s', conversation]])]]), lifecycle: { isLocked: () => false }, saveConversations: async () => {}, publish() {},
    compactService: { run: async () => { seen.push('compact'); return { status: 'completed' }; } },
    promptService: { start: (_item, sid, data) => execution.start(profile.id, sid, 'prompt', async () => {
      seen.push(data.text);
      if (data.text === 'current') await new Promise((resolve, reject) => { finish = resolve; rejectCurrent = reject; });
      data.onAccepted(); return { stopReason: 'end_turn' };
    }) },
  });
  service.resume(profile.id, 's');
  for (let n = 0; n < 10 && !finish; n++) await setImmediate();
  assert.equal(conversation.workState.queueRunning.id, 'running');
  assert.deepEqual(conversation.workState.queue.map(x => x.id), ['later']);
  const edit = createSessionEditActions({ lifecycle: { isLocked: () => false }, conversations: new Map([[profile.id, new Map([['s', conversation]])]]), saveConversations: async () => {} });
  await edit({ operation: 'work-state', id: profile.id, item: profile, input: { sessionId: 's', value: {
    queueBase: [{ id: 'running', text: 'current' }, { id: 'later', text: 'later' }],
    queue: [{ id: 'priority', kind: 'compact', text: '/compact', autoCompact: true }, { id: 'running', text: 'edited while executing' }, { id: 'later', text: 'later' }],
  } } });
  assert.deepEqual(conversation.workState.queue.map(x => x.id), ['priority', 'later'], 'stale save cannot restore the running item');
  assert.equal(conversation.workState.queueRunning.text, 'current', 'running payload cannot be edited');
  service.resume(profile.id, 's');
  assert.deepEqual(seen, ['current'], 'priority work cannot interrupt current execution');
  finish();
  for (let n = 0; n < 30; n++) await setImmediate();
  assert.deepEqual(seen, ['current', 'compact', 'later']);
  assert.equal(conversation.workState.queueRunning, null);
  conversation.workState.queue = [{ id: 'running', text: 'current' }, { id: 'later', text: 'later' }];
  finish = null;
  service.resume(profile.id, 's');
  for (let n = 0; n < 10 && !finish; n++) await setImmediate();
  rejectCurrent(new Error('rate limit'));
  for (let n = 0; n < 20; n++) await setImmediate();
  assert.deepEqual(conversation.workState.queue.map(x => x.id), ['running', 'later']);
  assert.equal(service.snapshot(profile.id, 's').pauseReason, 'rate_limit');
}
console.log('PASS: running reservation is invisible to pending order, priority compaction follows current work, rejected work returns once');
