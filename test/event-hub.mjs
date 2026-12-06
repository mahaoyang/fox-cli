import assert from 'node:assert/strict';
import { createEventPublisher } from '../server/infrastructure/events/hub.mjs';
const received = [];
const healthy = { writableLength: 0, write: packet => received.push(packet) };
const slow = { writableLength: 90, destroy() { this.destroyed = true; } };
const closed = { destroyed: true };
const broken = { writableLength: 0, write() { throw Error('closed socket'); }, destroy() { throw Error('already closed'); } };
const listeners = new Set([broken, healthy, slow, closed]);
const publish = createEventPublisher({ streams: new Map([['a', listeners]]), maxBufferedBytes: 100 });
publish('a', 'update', { text: '中文' });
assert.equal(received.length, 1);
assert.match(received[0], /中文/);
assert.equal(slow.destroyed, true);
assert.deepEqual([...listeners], [healthy]);
publish('missing', 'status', {});
console.log('PASS: event fanout, slow subscriber isolation, disconnected cleanup');

{
  const { createEventPackets } = await import('../server/transport/event-packet.mjs');
  const packets = createEventPackets();
  const decode = frame => JSON.parse(frame.split('\n').find(line => line.startsWith('data: ')).slice(6));
  assert.equal(decode(packets.packet('p', 'ready', {}).envelope).eventId, 0);
  const task = { sessionId: 's', taskId: 't', status: 'running' };
  const update = decode(packets.packet('p', 'task', task).envelope);
  assert.deepEqual(update, { eventId: 1, profileId: 'p', sessionId: 's', taskId: 't', type: 'task', payload: task });
  assert.equal(decode(packets.packet('p', 'ready', { tasks: [task] }).envelope).eventId, update.eventId);
  assert.ok(decode(packets.packet('p', 'status', {}).envelope).eventId > update.eventId);
}
