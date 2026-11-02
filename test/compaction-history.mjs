import assert from 'node:assert/strict';
import { createCompactService } from '../server/application/tasks/compact.mjs';
import { previewMessages } from '../shared/policies/history-preview.js';
const entry = { events: [{ update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '之前的消息' } } }] };
const published = [];
let saved = 0;
const service = createCompactService({
  runner: { start: (_id, _sid, _kind, execute) => ({ promise: execute() }) },
  conversations: new Map([['p', new Map([['s', entry]])]]),
  lifecycle: { isLocked: () => false }, initializations: new Map([['p', { agentCapabilities: { _meta: { fox: { extensionMethods: ['session/compact'] } } } }]]),
  operation: () => 'session/compact', compaction: { get: () => null, prepare: () => async () => ({ status: 'completed' }) },
  saveConversations: () => saved++, publish: (...args) => published.push(args),
});
await service.run({ id: 'p' }, 's');
assert.equal(saved, 2);
assert.equal(published[0][1], 'acp-update');
assert.equal(entry.continuationKind, 'compaction');
assert.match(entry.continuation, /之前的消息/, 'the next prompt gets a bounded snapshot of the preserved dialogue');
assert.ok(Buffer.byteLength(entry.continuation) <= 24000);
assert.deepEqual(previewMessages(JSON.parse(JSON.stringify(entry.events))), [
  { role: 'user', text: '之前的消息' }, { role: 'status', text: '上下文已压缩', compaction: true },
]);
console.log('PASS: compaction preserves dialogue and persists a replayable status record');
