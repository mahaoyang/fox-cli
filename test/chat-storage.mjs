import assert from 'node:assert/strict';
import { createResourceState } from '../public/core/resource-state.js';
import { createChatStorage } from '../public/features/composer/chat-storage.js';

const values = new Map();
const input = { value: '', style: {}, scrollHeight: 24 };
globalThis.localStorage = {
  getItem: key => values.get(key) ?? null,
  setItem: (key, value) => values.set(key, value),
};
const draftEvents = [];
globalThis.document = { querySelector: () => input, dispatchEvent: event => { draftEvents.push(event.detail); } };
globalThis.window = { addEventListener() {} };
let profile = { id: 'one', sessionId: null };
let editor = null;
globalThis.fetch = async () => ({ ok: true });
const options = {
  selected: () => profile,
  resources: createResourceState({ instances: () => [], report: message => { throw Error(message); } }),
  getQueueEditor: () => editor,
  clearQueueEditor: () => { editor = null; },
  draftGroupFor: key => ['first:linked', 'second:linked'].includes(key) ? 'linked' : undefined,
};
let store = createChatStorage(options);
store.syncDraft();
input.value = 'unsent message';
store.migrateNewDraft(profile, 'chat');
profile.sessionId = 'chat';
store.syncDraft();
store.saveDraft();
assert.deepEqual(draftEvents.at(-1), { key: 'one:chat', value: 'unsent message' });
assert.equal(input.value, 'unsent message', 'new session inherits composer draft');
const entry = { id: 'task', text: 'original', editing: true };
store.promptQueues.set('one:chat', [entry]);
editor = { entry, editor: { value: 'edit before blur' } };
store.persistChatWork();
editor = null;
store = createChatStorage(options);
store.syncDraft();
store.saveDraft();
assert.deepEqual(draftEvents.at(-1), { key: 'one:chat', value: 'unsent message' });
assert.equal(input.value, 'unsent message', 'draft survives reload');
assert.equal(store.promptQueues.get('one:chat')[0].text, 'original', 'an open editor cannot overwrite the runnable command');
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
// An incoming metadata/draft snapshot cannot replace text during active typing/IME.
document.activeElement = input;
input.value = 'typing locally';
options.resources.accept('restored:same-key', { draft: 'stale server draft', queue: [] });
store.syncDraft();
assert.equal(input.value, 'typing locally');
assert.equal(options.resources.get('restored:same-key').draft, 'typing locally');
document.activeElement = null;
input.value = 'late restored draft'; store.saveDraft();
// Attachment completions preserve their owner and edits made during upload.
input.dispatchEvent = () => store.saveDraft();
input.setRangeText = (text, start, stop) => {
  input.value = input.value.slice(0, start) + text + input.value.slice(stop);
  input.selectionStart = input.selectionEnd = start + text.length;
};
store.insertAttachment({ profileId: 'restored', sessionId: 'same-key', before: input.value, start: 0, stop: 0 }, '⟦first⟧');
assert.equal(input.value, '⟦first⟧late restored draft');
assert.equal(input.selectionStart, '⟦first⟧'.length, 'caret follows pasted attachment');
const target = { profileId: 'restored', sessionId: 'same-key', before: input.value, start: 0, stop: input.value.length };
input.value = 'edited during upload'; store.saveDraft();
store.insertAttachment(target, '⟦second⟧');
store.insertAttachment(target, '⟦third⟧');
assert.equal(input.value, 'edited during upload ⟦second⟧ ⟦third⟧', 'overlapping uploads retain all results and edits');
profile = { id: 'two', sessionId: 'other' }; store.syncDraft();
input.value = 'another composer'; store.saveDraft();
store.insertAttachment(target, '⟦background⟧');
assert.equal(input.value, 'another composer', 'background completion cannot modify current composer');
profile = { id: 'restored', sessionId: 'same-key' }; store.syncDraft();
assert.equal(input.value, 'edited during upload ⟦second⟧ ⟦third⟧ ⟦background⟧');
store.clearChatWork('restored', 'same-key');
store.insertAttachment(target, '⟦deleted⟧');
assert.equal(options.resources.records.has('restored:same-key'), false, 'late completion cannot recreate a deleted draft');
options.resources.accept('first:linked', { draft: 'shared' });
options.resources.accept('second:linked', { draft: 'shared' });
profile = { id: 'first', sessionId: 'linked' };
store.syncDraft();
profile = { id: 'second', sessionId: 'linked' };
store.syncDraft();
assert.equal(input.value, 'shared');
input.value = 'edited on second'; store.saveDraft();
store.insertAttachment({ profileId: 'first', sessionId: 'linked', before: 'shared', start: 6, stop: 6 }, '⟦late⟧');
assert.equal(input.value, 'edited on second ⟦late⟧', 'uploads follow the linked conversation');
assert.equal(options.resources.get('first:linked').draft, 'shared', 'stale branch does not submit an older draft');
document.activeElement = input;
await options.resources.flush();
options.resources.accept('second:linked', { draft: 'updated elsewhere' });
store.syncDraft();
assert.equal(input.value, 'updated elsewhere', 'a focused but unchanged input accepts a shared update');
document.activeElement = null;
options.resources.accept('first:@new', { draft: 'current new draft' });
options.resources.accept('second:@new', { draft: 'older new draft' });
profile = { id: 'first', sessionId: null };
store.syncDraft();
store.carryNewDraft('second');
profile = { id: 'second', sessionId: null };
store.syncDraft();
assert.equal(input.value, 'current new draft\n\nolder new draft');
assert.equal(options.resources.get('first:@new').draft, '');
await options.resources.flush();
console.log('PASS: drafts, queue edits, reload, new-session migration, deletion and profile isolation');

let scanned = 0;
for (let i = 0; i < 1000; i++) store.promptQueues.set('other:' + i, [{ id: 'test', get text() { scanned++; return 'unused'; } }]);
input.value = 'one draft changed';
store.saveDraft();
assert.equal(scanned, 0, 'typing must not read unrelated queues');
assert.equal(options.resources.get('second:@new').draft, input.value);
await options.resources.flush();
