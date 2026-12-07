import { createSessionDiscovery } from '../server/application/connections/discovery.mjs';
import { createTaskQueryActions } from '../server/application/queries/task-actions.mjs';
import { referencePathExists } from '../server/infrastructure/files/paths.mjs';
import { createTransferReferenceResolver } from '../server/application/sessions/transfer-references.mjs';
const transferReferences = createTransferReferenceResolver(referencePathExists);
import assert from 'node:assert/strict';
import { createCompactService } from '../server/application/tasks/compact.mjs';
import { previewMessages } from '../shared/policies/history-preview.js';
const entry = { events: [{ update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '之前的消息' } } }] };
const published = [];
let saved = 0;
const service = createCompactService({ transferReferences,
  runner: { start: (_id, _sid, _kind, execute) => ({ promise: execute() }) },
  conversations: new Map([['p', new Map([['s', entry]])]]),
  lifecycle: { isLocked: () => false },
  operation: () => 'session/compact', compaction: { get: () => null, prepare: () => async () => ({ status: 'completed' }) },
  saveConversations: () => saved++, publish: (...args) => published.push(args),
});
await service.run({ id: 'p' }, 's');
assert.equal(saved, 2);
assert.equal(published[0][1], 'acp-update');
assert.equal(entry.continuation, undefined, 'native compaction should not re-inject history JSONL into the next same-session prompt');
assert.equal(entry.continuationKind, undefined);
assert.ok(entry.transferSeed, 'compaction still stores a transfer checkpoint for later migration');
assert.deepEqual(previewMessages(JSON.parse(JSON.stringify(entry.events))), [
  { role: 'user', text: '之前的消息' }, { role: 'status', text: '上下文已压缩', compaction: true },
]);
console.log('PASS: compaction preserves dialogue and persists a replayable status record');
for (const provider of ['codex', 'deepseek', 'kiro']) {
  for (const status of ['completed', 'failed', 'cancelled']) {
    const calls = [], events = [];
    const methods = ['session/compact', 'session/context', 'account/usage'];
    const service = createCompactService({ transferReferences,
      runner: { start: (_id, _sid, _kind, execute) => ({ promise: execute() }) },
      conversations: new Map([['p', new Map([['s', { events: [] }]])]]),
      lifecycle: { isLocked: () => false },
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
    assert.deepEqual(calls, []);
    assert.equal(events.filter(e => e[1] === 'account-usage').length, 0);
  }
}
console.log('PASS: compaction does not query context or account usage for any provider');


// Capability negotiation honors advertised aliases and sends the matching arguments.
const instances = new Map([['p', { provider: 'claude' }]]);
const initializations = new Map();
const calls = [];
const rpc = async (_id, method, params) => { calls.push([method, params]); return {}; };
const { operation } = createSessionDiscovery({ instances, initializations, rpc });
const context = createTaskQueryActions({ conversations: new Map([['p', new Map([['s', {}]])]]), rpc, operation });
const input = { operation: 'context', id: 'p', input: { sessionId: 's' } };
assert.equal((await context(input)).status, 409);
assert.equal(calls.length, 0);
initializations.set('p', { agentCapabilities: { _meta: { fox: { extensionMethods: 'session/context' } } } });
assert.equal((await context(input)).status, 409);
initializations.set('p', { agentCapabilities: { _meta: { kiro: { extensionMethods: ['_kiro/session/context'] } } } });
assert.equal((await context(input)).status, 200);
assert.deepEqual(calls.pop(), ['_kiro/session/context', { sessionId: 's', subcommand: 'show' }]);
initializations.set('p', { agentCapabilities: { _meta: { fox: { extensionMethods: ['session/context', '_kiro/session/context'] } } } });
assert.equal((await context(input)).status, 200);
assert.deepEqual(calls.pop(), ['session/context', { sessionId: 's' }]);
console.log('PASS: Fox negotiates the actual context capability and matches the request shape to the selected method');

instances.get('p').provider = 'kiro';
const mixed = { fox: { extensionMethods: ['session/context'] }, kiro: { extensionMethods: ['_kiro/session/context'] } };
initializations.set('p', { agentCapabilities: { _meta: mixed } });
assert.equal((await context(input)).status, 200);
assert.deepEqual(calls.pop(), ['_kiro/session/context', { sessionId: 's', subcommand: 'show' }]);
mixed.fox.extensionMethods = 'malformed';
assert.equal((await context(input)).status, 200);
assert.deepEqual(calls.pop(), ['_kiro/session/context', { sessionId: 's', subcommand: 'show' }]);
