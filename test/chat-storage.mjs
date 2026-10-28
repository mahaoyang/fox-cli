import assert from 'node:assert/strict';
import { createResourceState } from '../public/modules/resource-state.js';
import { createChatStorage } from '../public/modules/chat-storage.js';

const values = new Map();
const input = { value: '', style: {}, scrollHeight: 24 };
globalThis.localStorage = {
  getItem: key => values.get(key) ?? null,
  setItem: (key, value) => values.set(key, value),
};
globalThis.document = { querySelector: () => input };
globalThis.window = { addEventListener() {} };
let profile = { id: 'one', sessionId: null };
let editor = null;
globalThis.fetch = async () => ({ ok: true });
const options = {
  selected: () => profile,
  resources: createResourceState({ instances: () => [], report: message => { throw Error(message); } }),
  getQueueEditor: () => editor,
  clearQueueEditor: () => { editor = null; },
};
let store = createChatStorage(options);
store.syncDraft();
input.value = 'unsent message';
store.migrateNewDraft(profile, 'chat');
profile.sessionId = 'chat';
store.syncDraft();
assert.equal(input.value, 'unsent message', 'new session inherits composer draft');
const entry = { id: 'task', text: 'original', editing: true };
store.promptQueues.set('one:chat', [entry]);
editor = { entry, editor: { value: 'edit before blur' } };
store.persistChatWork();
editor = null;
store = createChatStorage(options);
store.syncDraft();
assert.equal(input.value, 'unsent message', 'draft survives reload');
assert.equal(store.promptQueues.get('one:chat')[0].text, 'edit before blur');
assert.equal(store.promptQueues.get('one:chat')[0].editing, false);
profile = { id: 'two', sessionId: 'other' };
store.syncDraft();
assert.equal(input.value, '');
input.value = 'other profile';
store.saveDraft();
profile = { id: 'one', sessionId: 'chat' };
store.syncDraft();
editor = { entry: store.promptQueues.get('one:chat')[0], editor: { value: 'pending' } };
store.clearChatWork('one', 'chat');
assert.equal(input.value, '');
assert.equal(editor, null);
assert(!store.promptQueues.has('one:chat'));
store = createChatStorage(options);
store.syncDraft();
assert.equal(input.value, '', 'deleted session cannot restore draft');
profile = { id: 'two', sessionId: 'other' };
store.syncDraft();
assert.equal(input.value, 'other profile', 'deletion preserves another profile');
store.clearChatWork('two');
assert.equal(input.value, '');
// SSE may select a restored session before its full work-state response arrives.
profile = { id: 'restored', sessionId: 'same-key' };
store.syncDraft();
options.resources.accept('restored:same-key', { draft: 'late restored draft', queue: [{ id: 'saved', text: 'saved task' }] });
store.syncDraft();
assert.equal(input.value, 'late restored draft', 'hydrate active composer even when selection key is unchanged');
assert.equal(store.promptQueues.get('restored:same-key')[0].text, 'saved task');
await options.resources.flush();
console.log('PASS: drafts, queue edits, reload, new-session migration, deletion and profile isolation');
