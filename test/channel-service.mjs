// The assembled channel service behind its real HTTP routes; only the bridge command is a stand-in.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import nodeFs from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createZip } from '../server/infrastructure/files/zip.mjs';
import { createChannelBridgeService } from '../server/infrastructure/components/channel-bridge/index.mjs';
import { createChannelCredentials } from '../server/infrastructure/components/channel-bridge/credentials.mjs';
import { createChannelsRoutes } from '../server/transport/channels.mjs';

if (process.platform === 'win32') { console.log('SKIP: the stand-in bridge is a shell script'); process.exit(0); }

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-channel-service-'));
delete process.env.CHANNEL_BRIDGE_DATA_DIR;
const wheel = 'channel_bridge-0.0.1-py3-none-any.whl', calls = path.join(root, 'calls');
const home = path.join(root, 'data', 'channel-bridge'), bin = path.join(home, 'venv', 'bin');
await fs.mkdir(path.join(root, 'vendor', 'channel-bridge'), { recursive: true });
await fs.mkdir(bin, { recursive: true });
await fs.writeFile(path.join(root, 'vendor', 'channel-bridge', wheel), 'wheel');
await fs.writeFile(path.join(home, 'venv', '.installed-wheel'), `${wheel}:sha256:${createHash('sha256').update('wheel').digest('hex')}`);
await fs.writeFile(path.join(bin, 'channel-bridge'), `#!/bin/sh\necho "$*" >> '${calls}'\ncase "$*" in *languages*stale) echo '{"ok":false,"error":{"code":"EDIT_CONFLICT","message":"stale"}}'; exit 12;; *--avatar-only*pictured) mkdir -p '${home}/data/avatars'; printf x >> '${home}/data/avatars/pictured'; echo '{"ok":true,"data":{"status":"active"}}';; *--sync-name*lost) echo '{"ok":true,"data":{"status":"disconnected"}}';; *--sync-name*) echo '{"ok":true,"data":{"status":"active","name":"线上名"}}';; *list*) echo '{"ok":true,"data":[]}';; *) echo '{"ok":true,"data":{}}';; esac\n`, { mode: 0o755 });

const route = createChannelsRoutes({ channelBridge: createChannelBridgeService({ ROOT: root, DATA: path.join(root, 'data'), background: false }) });
const server = http.createServer(async (req, res) => {
  try {
    await route({ req, res, url: new URL(req.url, 'http://localhost') });
    if (!res.writableEnded) res.writeHead(404).end('{}');
  } catch (error) { res.writeHead(error.status || 500).end(JSON.stringify({ error: error.message })); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const request = async (method, url, payload, headers = {}) => {
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/channels${url}`, { method, headers, body: payload });
  return { status: response.status, data: await response.json() };
};
try {
  const saved = await request('PUT', '/demo/voice', JSON.stringify({ referenceId: 'ref' }));
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.voice, { provider: 'fish-audio', referenceId: 'ref', model: 's1' });
  assert.equal((await request('PUT', '/demo/voice', JSON.stringify({ clear: true }))).data.voice, null);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(home, 'channel-meta.json'), 'utf8')), { demo: {} });

  const revision = 'c'.repeat(24);
  assert.equal((await request('GET', '/demo/languages')).status, 200);
  assert.equal((await request('PUT', '/demo/languages?episode=12', JSON.stringify({ revision, policy: 'inherit' }))).status, 200);
  assert.equal((await request('PUT', '/demo/languages?episode=invalid', JSON.stringify({ revision, policy: {} }))).status, 400);
  assert.equal((await request('PUT', '/demo/languages', '{}')).status, 400);
  assert.equal((await request('PUT', '/demo/languages', JSON.stringify({ revision, policy: 'inherit' }))).status, 400);
  assert.equal((await request('PUT', '/stale/languages', JSON.stringify({ revision, policy: {} }))).status, 409);
  assert.match(await fs.readFile(calls, 'utf8'), /channel languages --episode-id=12 --revision=c{24} --set=inherit -- demo/);

  const zip = createZip([{ name: 'manifest.json', data: Buffer.from(JSON.stringify({
    type: 'fox-channel-bundle', channels: [{ channel_id: 'faceless', name: '无头像' }], tokens: { faceless: { token: 'x' } },
  })) }]);
  const preview = await request('POST', '/bundle/import?dryRun=1', zip);
  assert.equal(preview.status, 200, preview.data.error);
  const imported = await request('POST', `/bundle/import?uploadId=${preview.data.uploadId}`, '{}', { 'content-type': 'application/json' });
  assert.equal(imported.status, 200, imported.data.error);
  assert.equal(imported.data.summary.channelsAdded, 1);
  for (let wait = 0; wait < 100 && !(await fs.readFile(calls, 'utf8')).includes('--avatar-only'); wait++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.match(await fs.readFile(calls, 'utf8'), /channel verify --avatar-only -- faceless/);

  // Syncing the profile replaces an existing picture too, and tells when none could be fetched.
  for (const round of [1, 2]) {
    assert.deepEqual((await request('POST', '/pictured/sync-name')).data, { status: 'active', name: '线上名', avatarSynced: true }, `round ${round}`);
  }
  assert.deepEqual((await request('POST', '/plain/sync-name')).data, { status: 'active', name: '线上名', avatarSynced: false });
  assert.deepEqual((await request('POST', '/lost/sync-name')).data, { status: 'disconnected' });
  assert.doesNotMatch(await fs.readFile(calls, 'utf8'), /--avatar-only -- lost/);

  // Channel names may equal a route word.
  assert.equal((await request('GET', '/bundle/playlists')).status, 200);
  assert.equal((await request('DELETE', '/comments')).status, 200);

  // A disk error in the middle of an upload is answered instead of leaving the import waiting.
  const createWriteStream = nodeFs.createWriteStream;
  let failedPath;
  nodeFs.createWriteStream = (file, options) => {
    failedPath = file;
    const stream = createWriteStream(file, options);
    stream._write = (chunk, encoding, done) => setImmediate(done, Object.assign(new Error('磁盘空间不足'), { code: 'ENOSPC' }));
    stream._writev = null;
    return stream;
  };
  try {
    const failed = await new Promise((resolve, reject) => {
      const req = http.request(`http://127.0.0.1:${server.address().port}/api/channels/bundle/import?dryRun=1`, { method: 'POST', signal: AbortSignal.timeout(5000) }, async res => {
        let text = '';
        for await (const part of res) text += part;
        resolve({ status: res.statusCode, data: JSON.parse(text) });
      });
      req.on('error', reject);
      req.write(Buffer.alloc(1000));
      setTimeout(() => req.end(Buffer.alloc(200_000)), 200);
    });
    assert.equal(failed.status, 400);
    assert.match(failed.data.error, /磁盘空间不足/);
    await assert.rejects(fs.access(failedPath));
  } finally { nodeFs.createWriteStream = createWriteStream; }

  // Concurrent key edits all survive, and a failed one does not block the rest.
  const keyStore = async (name, files = {}) => {
    const keysDir = path.join(root, name), tokensDir = path.join(keysDir, 'tokens');
    await fs.mkdir(tokensDir, { recursive: true });
    for (const [file, text] of Object.entries(files)) await fs.writeFile(path.join(keysDir, file), text);
    return createChannelCredentials({ keysDir, tokensDir, ensureDirs: async () => {} });
  };
  const ids = status => status.platformKeys.map(key => key.id).sort();
  const store = await keyStore('concurrent');
  const edits = await Promise.allSettled([
    store.savePlatformKey({ id: 'a', value: '1234567890' }), store.activatePlatformKey('missing'),
    store.savePlatformKey({ id: 'b', platform: 'other', value: 'abcdefghijklmnopqrst' }),
    store.savePlatformKey({ platform: 'youtube', value: JSON.stringify({ schema_version: 1, api_key: 'bundled', oauth_client: { client_id: 'c', client_secret: 's' } }) }),
  ]);
  assert.deepEqual(edits.map(edit => edit.status), ['fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
  const status = await store.getCredentialsStatus();
  assert.equal(status.platformKeys.length, 4);
  assert.deepEqual(['a', 'b'].map(id => status.platformKeys.find(key => key.id === id).preview), ['••••90', 'abcdef••••••qrst']);

  // Legacy files are imported once: deleting the entry sticks, also for installs that predate the marker.
  const secret = JSON.stringify({ installed: { client_id: 'c', client_secret: 's' } });
  const legacy = { 'YTAPI.txt': 'legacy-key', 'client_secret_1.json': secret };
  const fresh = await keyStore('legacy', legacy);
  assert.deepEqual(ids(await fresh.getCredentialsStatus()), ['yt-api-default', 'yt-oauth-default']);
  assert.deepEqual(ids(await fresh.deletePlatformKey('yt-api-default')), ['yt-oauth-default']);
  assert.deepEqual(ids(await fresh.deletePlatformKey('yt-oauth-default')), []);
  assert.deepEqual(ids(await (await keyStore('legacy')).getCredentialsStatus()), []);
  assert.equal(await fs.readFile(path.join(root, 'legacy', 'YTAPI.txt'), 'utf8'), 'legacy-key');
  const upgraded = await keyStore('upgraded', { ...legacy, 'platform-keys.json': JSON.stringify([
    { id: 'yt-api-default', platform: 'youtube', kind: 'api_key', value: 'legacy-key', active: true },
  ]) });
  assert.deepEqual(ids(await upgraded.deletePlatformKey('yt-api-default')), ['yt-oauth-default']);
  // A damaged marker must not take the channel page down; a lost key list still recovers from youtube.json.
  const damaged = await keyStore('damaged', { 'legacy-migrations.json': '{', 'youtube.json': JSON.stringify({ schema_version: 1, api_key: 'kept' }) });
  assert.deepEqual(ids(await damaged.getCredentialsStatus()), ['yt-api-default']);
} finally {
  server.close(); server.closeAllConnections();
  await fs.rm(root, { recursive: true, force: true });
}
console.log('PASS: channel voice is saved and cleared over HTTP; importing a channel without an avatar fetches it later; failed uploads are answered; platform keys survive concurrent edits and stay deleted');
