import assert from 'node:assert/strict';
import { createSessionMessageCache } from '../public/features/conversation/session-message-cache.js';

const cache = createSessionMessageCache({ maxEntries: 2, maxBytes: 2048 });
const first = [{ role: 'user', text: 'first' }];
const second = [{ role: 'assistant', text: 'second' }];
const third = [{ role: 'user', text: 'third' }];

cache.set('a:1', first, 'epoch:1');
cache.set('a:2', second, 'epoch:2');
assert.equal(cache.get('a:1').messages, first);
cache.set('a:3', third, 'epoch:3');
assert.equal(cache.get('a:1'), undefined, 'FIFO eviction removes the oldest inserted session');
assert.equal(cache.get('a:2').messages, second);
assert.equal(cache.get('a:3').historyVersion, 'epoch:3');
assert.equal(cache.size, 2);
assert.equal(cache.take('a:2').messages, second, 'taking a transcript releases it while the session is active');
assert.equal(cache.get('a:2'), undefined);
cache.set('a:2', second, 'epoch:2');

const large = [{ text: 'x'.repeat(2048) }];
assert.equal(cache.set('a:large', large, 'epoch:4'), false, 'one transcript over the memory budget is not cached');
assert.equal(cache.size, 2, 'oversized transcripts do not evict useful cached sessions');
cache.delete('a:2');
assert.equal(cache.get('a:2'), undefined);
cache.clear();
assert.equal(cache.size, 0);
assert.equal(cache.bytes, 0);
const bounded = createSessionMessageCache();
assert(bounded.set('s', Array(800).fill({ role: 'tool' }), 'e:1'));
assert(!bounded.set('s', Array(801).fill({ role: 'tool' }), 'e:2'));
assert.equal(bounded.size, 0, 'an oversized replacement also evicts the old revision');
assert.equal(bounded.bytes, 0);
console.log('PASS bounded FIFO session message cache');
