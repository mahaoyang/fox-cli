import assert from 'node:assert/strict';
import { editedQueue, nextBatch, queueTask, recoverReservations } from '../server/domain/queue.mjs';

const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(id => ({ id, text: id }));
const { command, pending } = nextBatch([a, b, c, d], c.id);
assert.deepEqual(command.batchIds, ['a', 'b']);
assert.deepEqual(pending, [c, d]);

const work = { queueRunning: command, queueSteering: c, queueConsumed: ['old'], queue: [d] };
const stale = [a, b, c, { ...d, editing: true, batchIds: ['fake'] }, { id: 'old', text: 'stale' }];
for (const base of [undefined, [d]]) assert.deepEqual(editedQueue(work, stale, base), [d]);
assert.equal(queueTask(work, 'p', 's', b.id).status, 'running');

// Recover both reservations, including an old snapshot that kept the same IDs pending.
work.queue = [a, b, c, d];
recoverReservations(work);
assert.deepEqual(work.queue, [d]);
assert.deepEqual(work.queueConsumed, ['old', 'a', 'b', 'c']);
for (const id of ['a', 'b', 'c']) assert.equal(queueTask(work, 'p', 's', id).status, 'unconfirmed');
assert.equal(queueTask(work, 'p', 's', d.id).status, 'queued');
const recovered = structuredClone(work);
recoverReservations(work);
assert.deepEqual(work, recovered);
console.log('PASS: stale edits and restart recovery preserve running and steering batch ownership');
