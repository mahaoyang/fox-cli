import assert from 'node:assert/strict';
import { createPlaylistPanel } from '../public/components/channels/playlists.js';

const calls = [], messages = [];
const panel = createPlaylistPanel({
  api(url, method, body, options) {
    return new Promise((resolve, reject) => calls.push({ url, method, resolve, reject, signal: options?.signal }));
  },
  render() {}, updated() {}, confirmAction: async () => true, toast: message => messages.push(message),
});
const click = (action, id = 'a') => panel.handle({ dataset: { playlistId: 'pl' } }, id, action);
const open = click('playlists');
calls[0].resolve({ playlists: ['pl'] });
await open;
const refresh = click('playlist-refresh');
const remove = click('playlist-delete');
await Promise.resolve();
assert.equal(calls[2].method, 'DELETE');
calls[2].resolve({});
await Promise.resolve();
assert.ok(calls[1].signal.aborted);
calls[3].resolve({ playlists: [] });
await remove;
calls[1].resolve({ playlists: ['pl'] });
await refresh;
assert.deepEqual(panel.get('a'), []);
const late = click('playlist-refresh');
await click('playlists');
const other = click('playlists', 'b');
calls[5].resolve({ playlists: ['other'] });
calls[4].resolve({ playlists: ['stale'] });
await Promise.all([late, other]);
assert.equal(panel.get('a'), undefined);
assert.deepEqual(panel.get('b'), ['other']);
const failure = click('playlist-delete', 'b');
await Promise.resolve();
calls[6].resolve({});
await Promise.resolve();
calls[7].reject(new Error('offline'));
await failure;
assert.match(messages.at(-1), /操作已成功，列表刷新失败/);
assert.equal(panel.get('b'), undefined);
const pending = click('playlists');
panel.reset();
assert.ok(calls[8].signal.aborted);
calls[8].resolve({ playlists: ['stale'] });
await pending;
assert.equal(panel.get('a'), undefined);
