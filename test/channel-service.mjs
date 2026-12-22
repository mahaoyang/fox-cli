// The assembled channel service behind its real HTTP routes; only the bridge command is a stand-in.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createZip } from '../server/infrastructure/files/zip.mjs';
import { createChannelBridgeService } from '../server/infrastructure/components/channel-bridge/index.mjs';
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
await fs.writeFile(path.join(bin, 'channel-bridge'), `#!/bin/sh\necho "$*" >> '${calls}'\ncase "$*" in *list*) echo '{"ok":true,"data":[]}';; *) echo '{"ok":true,"data":{}}';; esac\n`, { mode: 0o755 });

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

  // Channel names may equal a route word.
  assert.equal((await request('GET', '/bundle/playlists')).status, 200);
  assert.equal((await request('DELETE', '/comments')).status, 200);
} finally {
  server.close(); server.closeAllConnections();
  await fs.rm(root, { recursive: true, force: true });
}
console.log('PASS: channel voice is saved and cleared over HTTP; importing a channel without an avatar fetches it later');
