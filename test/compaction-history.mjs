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
for (const provider of ['codex', 'deepseek', 'kiro']) {
  for (const status of ['completed', 'failed', 'cancelled']) {
    const calls = [], events = [];
    const methods = ['session/compact', 'session/context', 'account/usage'];
    const service = createCompactService({
      runner: { start: (_id, _sid, _kind, execute) => ({ promise: execute() }) },
      conversations: new Map([['p', new Map([['s', { events: [] }]])]]),
      lifecycle: { isLocked: () => false },
      initializations: new Map([['p', { agentCapabilities: { _meta: { fox: { extensionMethods: methods } } } }]]),
      operation: (_id, feature) => ({ compact: methods[0], context: methods[1], usage: methods[2] })[feature],
      compaction: { get: () => null, prepare: () => async () => ({ status }) },
      rpc: async (_id, method, params) => {
        calls.push([method, params]);
        if (method === 'session/context') throw new Error('context unavailable');
        return { success: true, data: { provider } };
      },
      saveConversations: async () => {}, publish: (...args) => events.push(args),
    });
    assert.equal((await service.run({ id: 'p', provider }, 's')).status, status);
    const refresh = provider !== 'kiro' && status === 'completed';
    assert.deepEqual(calls, refresh ? [['session/context', { sessionId: 's' }], ['account/usage', {}]] : []);
    assert.equal(events.filter(e => e[1] === 'account-usage').length, refresh ? 1 : 0);
  }
}
console.log('PASS: one post-compaction refresh for Codex/DeepSeek only, isolated query failures');
