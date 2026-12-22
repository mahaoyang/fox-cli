import assert from 'node:assert/strict';
import { createConversationState } from '../server/application/state/catalog.mjs';
import { createConversationCatalog } from '../server/application/state/conversations.mjs';
import { createSessionTransferActions } from '../server/application/sessions/transfer-actions.mjs';

// A move that fails after the target CLI session exists must leave nothing behind on the target.
async function failedMove({ failAt }) {
  const source = { id: 'a', provider: 'kiro', settings: {} }, target = { id: 'b', provider: 'codex', settings: {} };
  const instances = new Map([['a', source], ['b', target]]);
  const conversationState = createConversationState();
  const { conversations, sessions } = conversationState;
  const original = { sessionId: 'old', title: '原会话', cwd: '/work', events: [], files: {}, settings: {}, workState: {} };
  conversationState.put('a', original); conversationState.select('a', 'old');
  conversationState.put('b', { sessionId: 'existing', events: [], cwd: '/other' }); conversationState.select('b', 'existing');
  let registry = { existing: '/other' };
  const closed = [], published = [];
  const { rememberSession } = createConversationCatalog({ conversationState, conversations, instances, changed: id => published.push([...conversations.get(id).keys()]), checkpoint() {} });
  const transfer = createSessionTransferActions({
    instances, conversations, sessions, conversationState, rememberSession, DATA: '', instanceHome: () => '',
    lifecycle: {
      exclusive: (_id, fn) => fn(), requireNoDurableTasks() {}, async retireTransferred() {},
      async closeRuntime(id, entry) { closed.push(`${id}:${entry.sessionId}`); },
    },
    providerSessions: { async prepareCreate() {}, async create() { return { sessionId: 'new', cwd: '/work', configOptions: [] }; } },
    async startAcp() {}, hasActivePrompt: () => false, sanitize: value => value,
    publish: (id, type) => published.push(type),
    async transferReferences() { if (failAt === 'references') throw new Error('references failed'); return {}; },
    async transferContextPlan() { return { seed: {}, context: '', info: {} }; },
    async saveConversations() { if (failAt === 'save') throw new Error('disk full'); },
    sessionRegistry: () => ({ ...registry }), saveSessionRegistry(value) { registry = value; },
  });
  await assert.rejects(transfer({ operation: 'transfer', id: 'a', item: source, input: { sessionId: 'old', targetId: 'b', mode: 'move' } }), /references failed|disk full/);
  assert.equal(conversations.get('a').get('old'), original, 'source survives');
  assert.deepEqual([...conversations.get('b').keys()], ['existing']);
  assert.equal(sessions.get('b'), 'existing', 'target selection is restored');
  assert.deepEqual(registry, { existing: '/other' }, 'workspace registration is rolled back');
  assert.ok(closed.includes('b:new'), 'orphan CLI session is closed');
  assert.deepEqual(published, [], 'clients never see a half-built session');
}
await failedMove({ failAt: 'references' });
await failedMove({ failAt: 'save' });
console.log('PASS: a failed move cleans up the target session, selection and registry');
