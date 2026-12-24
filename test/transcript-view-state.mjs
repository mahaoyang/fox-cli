import assert from 'node:assert/strict';
import { createTranscriptViewCache } from '../public/features/conversation/transcript-view-cache.js';
import { currentTurnTokens, estimateTokens } from '../public/features/conversation/output-tokens.js';
import { createCommandHold } from '../public/features/conversation/command-hold.js';

const cache = createTranscriptViewCache(2);
const transient = [];
cache.save('a', 1);
cache.save('b', 2);
cache.save(transient, 3);
cache.save('a', 4);
cache.save('c', 5);
assert.equal(cache.take('b'), undefined, 'oldest inactive session evicted');
assert.equal(cache.take('a'), 4);
assert.equal(cache.take('a'), undefined, 'active session leaves the cache');
assert.equal(cache.take('c'), 5);
assert.equal(cache.take(transient), 3);

const turn = { role: 'user' };
const messages = [
  { role: 'assistant', outputTokens: 500 }, turn,
  { role: 'assistant', outputTokens: 100, historyOnly: true },
  { role: 'assistant', outputTokens: 9 }, { role: 'thought', text: '思考中' },
  { role: 'tool', input: 'abcdefgh' },
];
assert.equal(estimateTokens(''), 0);
assert.equal(estimateTokens('a'), 1);
assert.equal(currentTurnTokens(messages, turn), 13);
turn.liveTokens = 0;
assert.equal(currentTurnTokens(messages, turn), 0, 'provider progress overrides estimates even at zero');

let time = 0;
const hold = createCommandHold(() => assert.fail('stale callback'), () => time);
const first = { role: 'tool', title: 'first' }, second = { role: 'tool', title: 'second' };
assert.equal(hold.pick(first, turn), first);
time = 799;
assert.equal(hold.pick(second, turn), first);
time = 800;
assert.equal(hold.pick(second, turn), second);
assert.equal(hold.pick(first, {}), first, 'a new turn supersedes the previous hold');
hold.reset();
console.log('PASS: bounded transcript state, turn token estimates and command hold');
