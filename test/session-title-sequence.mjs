import assert from 'node:assert/strict';
import { createConversationState } from '../server/application/state/catalog.mjs';
import { createConversationCatalog } from '../server/application/state/conversations.mjs';

const conversationState = createConversationState();
const conversations = conversationState.conversations;
const instances = new Map([
  ['profile-a', { settings: {} }],
  ['profile-b', { settings: {} }],
]);
const catalog = createConversationCatalog({
  conversationState, conversations, sessions: conversationState.sessions,
  instances, changed() {}, checkpoint() {},
});

const first = catalog.rememberSession('profile-a', { sessionId: 'opaque:id/one', cwd: '/a' });
const second = catalog.rememberSession('profile-b', { sessionId: 'provider-generated-uuid', cwd: '/b' });
const third = catalog.rememberSession('profile-a', { sessionId: 'another-internal-id', cwd: '/a' });
assert.deepEqual([first.title, second.title, third.title], ['会话 1', '会话 2', '会话 3']);

conversationState.remove('profile-b', second.sessionId);
const reused = catalog.rememberSession('profile-a', { sessionId: 'must-stay-unchanged', cwd: '/a' });
assert.equal(reused.title, '会话 2', 'reuses the lowest number freed in another profile');
assert.equal(reused.sessionId, 'must-stay-unchanged', 'display naming does not alter provider/internal IDs');

conversationState.remove('profile-a', first.sessionId);
third.title = 'A custom title';
const lowest = catalog.rememberSession('profile-b', { sessionId: 'id-with-gap', cwd: '/b' });
assert.equal(lowest.title, '会话 1', 'custom titles do not occupy a default-name number');
assert.deepEqual(
  [...conversations.values()].flatMap(rows => [...rows.values()].map(row => row.sessionId)),
  ['another-internal-id', 'must-stay-unchanged', 'id-with-gap'],
  'existing session IDs remain exactly as supplied',
);

console.log('PASS: new session titles reuse the lowest free number globally without changing session IDs');
const folder = 'C:\\projects\\视频剪辑\\';
assert.equal(catalog.rememberSession('profile-a', { sessionId: 'named', cwd: folder }, { folder }).title, '视频剪辑');
const uuid = '/projects/724317bc-c487-4046-bc74-3dbb2537a8dc';
assert.equal(catalog.rememberSession('profile-a', { sessionId: 'generated', cwd: uuid }, { folder: uuid }).title, '会话 3');
