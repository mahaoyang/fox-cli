import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createZip } from '../server/infrastructure/files/zip.mjs';
import { createChannelBundleService } from '../server/infrastructure/components/channel-bridge/bundle.mjs';

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-bundle-concurrency-'));
try {
  const channels = [{ channel_id: 'example' }];
  const service = createChannelBundleService({
    dataDir,
    ensureDirs: async () => {},
    readAllPlatformKeys: async () => [],
    runBridge: async () => channels.slice(),
    addChannel: async ({ channelId }) => {
      assert.ok(channels.every(channel => channel.channel_id !== channelId), 'renamed channel ID must be unique');
      channels.push({ channel_id: channelId });
    },
    avatarPath: () => null,
  });
  const buffer = createZip([{ name: 'manifest.json', data: Buffer.from(JSON.stringify({
    type: 'fox-channel-bundle', channels: [{ channel_id: 'example' }],
  })) }]);
  const options = { buffer, decisions: { channels: { example: 'rename' } } };
  const [first, second] = await Promise.all([
    service.importChannelBundle(options),
    service.importChannelBundle(options),
  ]);
  assert.equal(first.summary.channelsRenamed, 1);
  assert.equal(second.summary.channelsRenamed, 1);
  assert.deepEqual(channels.map(channel => channel.channel_id), ['example', 'example_2', 'example_3']);
} finally {
  await fs.rm(dataDir, { recursive: true, force: true });
}
console.log('PASS: concurrent channel backup imports allocate distinct channel IDs');
