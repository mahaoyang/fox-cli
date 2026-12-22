import assert from 'node:assert/strict';
import { createHistoryQueryActions } from '../server/application/sessions/history-actions.mjs';

const entry = (sessionId, archivedAt, text, sessionUpdate = 'agent_message_chunk') => [sessionId, {
  sessionId, archivedAt, events: [{ update: { sessionUpdate, content: { type: 'text', text } } }],
}];
const conversations = new Map([['p', new Map([
  entry('old', '2026-01-01', 'the Needle is here', 'user_message_chunk'),
  entry('new', '2026-02-01', '也有 needle'),
  entry('tool', '2026-01-15', 'needle', 'tool_call'),
  entry('open', null, 'needle'),
])]]);
const run = createHistoryQueryActions({ lifecycle: {}, conversations });
const search = query => run({ operation: 'history-search', id: 'p', item: {}, query: new URLSearchParams(query) });

assert.deepEqual((await search({ q: 'NEEDLE' })).value, { keys: ['new', 'old'], scanned: 3, total: 3 });
assert.deepEqual((await search({ q: 'needle', skip: '1' })).value, { keys: ['old'], scanned: 3, total: 3 });
assert.deepEqual((await search({ q: 'n' })).value, { keys: [], scanned: 0, total: 0 });

// Chunks of one reply stay contiguous; separate messages never join into a match.
const chunk = (text, extra = {}) => ({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, ...extra } });
const user = text => ({ update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text } } });
const found = async (events, q) => {
  conversations.set('p', new Map([['s', { sessionId: 's', archivedAt: '2026-01-01', events }]]));
  return (await search({ q })).value.keys.length === 1;
};
assert.ok(await found([chunk('alp'), chunk('habet')], 'alphabet'));
assert.ok(!await found([user('alpha'), chunk('beta')], 'phabe'));
assert.ok(!await found([chunk('alpha', { messageId: 'a' }), chunk('beta', { messageId: 'b' })], 'phabe'));
assert.ok(await found([chunk('al', { messageId: 'a' }), chunk('x', { messageId: 'b' }), chunk('pha', { messageId: 'a' })], 'alpha'));
assert.ok(!await found([chunk('alpha'), { update: { sessionUpdate: 'tool_call', toolCallId: 't' } }, chunk('beta')], 'phabe'));
assert.ok(!await found([chunk('draft', { messageId: 'a' }), chunk('final', { messageId: 'a', replace: true })], 'draft'));
// The whole query must match, and an oversized one is refused rather than shortened.
const long = 'x'.repeat(100);
assert.ok(await found([chunk(long + 'y')], long + 'y'));
assert.ok(!await found([chunk(long)], long + 'y'));
assert.equal((await search({ q: 'x'.repeat(1001) })).status, 400);
console.log('PASS: history body search finds archived messages, continues with skip and ignores short queries');
