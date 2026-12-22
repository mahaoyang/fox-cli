import assert from 'node:assert/strict';
import { createTabPreferences } from '../public/features/navigation/tab-preferences.js';

const a = { id: 'a', sessionId: '1', conversations: [{ sessionId: '1' }, { sessionId: '2' }] };
const b = { id: 'b', sessionId: '3', conversations: [{ sessionId: '3' }] };
const state = { instances: [a, b], selected: 'a' };
const reads = [], writes = [];
const prefs = createTabPreferences(state, key => {
  reads.push(key);
  return key === 'tab-order' ? '["b:3","b:3","gone",null]' : 'broken';
}, (key, value) => writes.push([key, JSON.parse(value)]));
const layout = prefs.tabLayout;
const keys = () => layout.list().map(tab => tab.key);
assert.equal(prefs.restoreActiveTab(), null);
layout.initialize();
assert.deepEqual(writes, [['tab-order', ['b:3', 'a:1', 'a:2']]]);
prefs.saveActiveTab('a', '1');
prefs.saveActiveTab('a', '1');
assert.deepEqual(writes.pop(), ['active-tab', { instanceId: 'a', sessionId: '1' }]);
state.instances.reverse();
a.conversations.reverse();
a.conversations[0].lastActivityAt = 'later';
const absent = a.conversations.pop();
assert.deepEqual(keys(), ['b:3', 'a:2']);
a.conversations.push(absent);
assert.deepEqual(keys(), ['b:3', 'a:1', 'a:2']);
layout.reorder(keys());
assert.equal(writes.length, 1, 'render, partial snapshots and identical order never write');
assert.deepEqual(reads, ['tab-order', 'active-tab']);

a.conversations.push({ sessionId: '4' });
layout.open('a:4');
layout.open('a:4');
assert.equal(writes.length, 2, 'SSE and HTTP acknowledge a single open');
layout.reorder(['a:2', 'b:3', 'a:1']);
assert.deepEqual(keys(), ['a:2', 'b:3', 'a:1', 'a:4'], 'a new tab survives an earlier drag');
a.conversations = a.conversations.filter(s => s !== absent);
const { neighbor, before } = layout.close('a:1');
assert.equal(neighbor.key, 'b:3', 'the left neighbor survives a snapshot arriving before close acknowledgement');
assert.equal(before, 'a:4');
a.conversations.push(absent);
layout.open('a:1', before);
assert.deepEqual(keys(), ['a:2', 'b:3', 'a:1', 'a:4']);
absent.handoffGroup = 'g';
absent.handoffBackground = true;
b.conversations.push({ sessionId: '5', handoffGroup: 'g', handoffBackground: false });
// The foreground snapshot can arrive between drag start and the transfer response.
layout.reorder(['a:1', 'a:2', 'b:3', 'a:4']);
assert.deepEqual(writes.at(-1), ['tab-order', ['handoff:g', 'a:2', 'b:3', 'a:4']]);
layout.reorder(['a:2', 'b:3', 'handoff:g', 'a:4']);
assert.deepEqual(writes.at(-1), ['tab-order', ['a:2', 'b:3', 'handoff:g', 'a:4']]);
layout.replace('a:1', 'handoff:g');
state.selected = 'b';
b.sessionId = '5';
assert.deepEqual(keys(), ['a:2', 'b:3', 'handoff:g', 'a:4']);
assert.equal(layout.list()[2].session.sessionId, '5');
const count = writes.length;
layout.replace('a:1', 'handoff:g');
assert.equal(writes.length, count);
assert.equal(reads.length, 2);

// Exercise the real browser preference adapter with inaccessible storage.
Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw Error('blocked'); } });
const memory = createTabPreferences(state).tabLayout;
memory.initialize();
const reversed = memory.list().map(tab => tab.key).reverse();
memory.reorder(reversed);
assert.deepEqual(memory.list().map(tab => tab.key), reversed);
console.log('PASS: tab order ownership, storage boundaries, drag races, undo and handoff');
