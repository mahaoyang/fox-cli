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
console.log('PASS: history body search finds archived messages, continues with skip and ignores short queries');
