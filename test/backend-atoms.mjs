import assert from 'node:assert/strict';
import { createRpcChannel } from '../server/infrastructure/rpc/channel.mjs';
import { createLazyHistory } from '../server/foundation/lazy-history.mjs';
import { createPeriodicTask } from '../server/foundation/periodic-task.mjs';
import { createShutdown } from '../server/application/maintenance/shutdown.mjs';
import { createConversationState, createProfileState } from '../server/application/state/catalog.mjs';
import { editHistory } from '../server/domain/history.mjs';

// The cache has independent read, mutation and acknowledged-write semantics.
let reads = 0, changes = 0;
const entries = Array.from({ length: 4 }, (_, i) => ({ sessionId: String(i) }));
const cache = createLazyHistory({ maxIdle: 1, load: () => { reads++; return []; }, changed: () => { changes++; } });
for (const entry of entries) cache.attach('p', entry, true);
for (const entry of entries) assert.deepEqual(entry.events, []);
assert.equal(changes, 0, 'history reads never schedule writes');
void entries[0].events;
assert.equal(reads, 5, 'read-only traversal still enforces the idle cache bound');
editHistory(entries[0], events => events.push({ text: 'first' }));
const saved = cache.capture(entries[0]);
editHistory(entries[0], events => events.push({ text: 'second' }));
cache.acknowledge(entries[0], saved.revision);
assert.equal(cache.capture(entries[0]).dirty, true, 'old acknowledgement cannot clear new writes');
assert.throws(() => editHistory(entries[0], events => { events.push({ text: 'partial' }); throw Error('edit failed'); }), /edit failed/);
assert.equal(changes, 3, 'partial edits remain tracked after an exception');
cache.dispose();

// No caller can insert or delete through catalog collection views.
const state = createConversationState();
state.put('p', { sessionId: 's' }); state.select('p', 's');
assert.equal(state.conversations.set, undefined);
assert.equal(state.conversations.get('p').delete, undefined);
state.remove('p', 's'); assert.equal(state.sessions.has('p'), false);
state.forget('p'); assert.equal(state.conversations.has('p'), false);
const profiles = createProfileState([{ id: 'a' }, { id: 'b' }, { id: 'old', archived: true }]);
assert.throws(() => profiles.reorder(['a','a']), /排序/);
assert.deepEqual([...profiles.instances.keys()], ['a', 'b', 'old']);
profiles.reorder(['b','a']); assert.deepEqual([...profiles.instances.keys()], ['b','a','old']);

// RPC mechanics are testable without provider or conversation dependencies.
const pending = new Map(), processes = new Map(); let packet;
processes.set('a', { stdin: { write: raw => { packet = JSON.parse(raw); } } });
const rpc = createRpcChannel({ acpProcesses: processes, pending });
const result = rpc.rpc('a', 'test', {}, 1000);
rpc.receive('other', { id: packet.id, result: 'wrong' });
assert.equal(pending.size, 1, 'cross-profile responses cannot settle a request');
rpc.receive('a', { id: packet.id, result: 'right' });
assert.equal(await result, 'right');
processes.set('a', { stdin: { write() { throw Error('closed pipe'); } } });
await assert.rejects(rpc.rpc('a', 'test', {}, 1000), /closed pipe/);
assert.equal(pending.size, 0, 'failed writes release pending request and timeout');
processes.set('a', { stdin: { write(raw, callback) { callback(Error('async failure')); } } });
await assert.rejects(rpc.rpc('a', 'test', {}, 1000), /async failure/);
assert.equal(pending.size, 0);

let release, runs = 0;
const task = createPeriodicTask({ intervalMs: 60000, run: () => { runs++; return new Promise(resolve => { release = resolve; }); } });
const first = task.tick(), duplicate = task.tick();
assert.equal(first, duplicate, 'overlapping maintenance coalesces');
await Promise.resolve();
let disposed = false;
const stopping = task.dispose().then(() => { disposed = true; });
await Promise.resolve(); assert.equal(disposed, false);
release(); await stopping;
await task.tick(); assert.equal(runs, 1, 'disposed tasks never start again');
const closed = [], errors = [];
const shutdown = createShutdown({ stages: [['one', () => { closed.push('one'); throw Error('failure'); }], ['two', () => closed.push('two')]], onError: name => errors.push(name) });
const closing = shutdown(); assert.equal(shutdown(), closing);
assert.equal((await closing).length, 1);
assert.deepEqual(closed, ['one', 'two']); assert.deepEqual(errors, ['one']);
console.log('PASS: cache read/write ownership, bounded cold reads, immutable collection views, RPC isolation, failure cleanup, maintenance concurrency and shutdown sequencing');

// Invalid timers cannot silently become a tight one-millisecond loop.
assert.throws(() => createPeriodicTask({ run() {}, intervalMs: 0 }), RangeError);
assert.throws(() => createPeriodicTask({ run() {}, intervalMs: Infinity }), RangeError);
assert.throws(() => createPeriodicTask({ run() {}, intervalMs: 10, initialMs: -1 }), RangeError);
let attempts = 0;
const retryable = createPeriodicTask({ intervalMs: 60000, run() { if (++attempts === 1) throw Error('retry me'); return 42; } });
await assert.rejects(retryable.tick(), /retry me/);
assert.equal(await retryable.tick(), 42, 'manual failure remains observable and retryable');
const drained = retryable.dispose();
assert.equal(retryable.dispose(), drained, 'disposal has stable identity');
await drained;
let reported;
const backgroundFailure = createPeriodicTask({ intervalMs: 60000, initialMs: 0, run() { throw Error('background failure'); }, onError(error) { reported = error; throw Error('observer failure'); } });
await new Promise(resolve => setTimeout(resolve, 20));
assert.equal(reported?.message, 'background failure');
await backgroundFailure.dispose();
