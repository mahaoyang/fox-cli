import assert from 'node:assert/strict';
import { createChannelSync } from '../server/infrastructure/components/channel-bridge/sync.mjs';

const calls = [];
const fresh = new Date().toISOString();
const channels = [
  { id: 'old', status: 'active', youtube_channel_id: 'UC', oauth_token_path: 'token', last_metrics_at: fresh },
  { id: 'new', status: 'active', youtube_channel_id: 'UC2', oauth_token_path: 'token', last_metrics_at: fresh, last_reach_at: fresh, last_synced_at: fresh },
  { id: 'gone', status: 'archived', youtube_channel_id: 'UC3', oauth_token_path: 'token' },
];
let installed = false;
let release;
const service = createChannelSync({
  background: false, installed: async () => installed, avatarUrl: async id => id === 'new' ? 'avatar' : '',
  async runBridge(args, options) {
    calls.push(args);
    if (args[1] === 'list') return channels;
    assert.equal(options.channelId, 'old');
    if (args[0] === 'memory') return new Promise(resolve => { release = resolve; });
  },
});
await service.sweep();
assert.deepEqual(calls, []);
installed = true;
const sweep = service.sweep();
await new Promise(resolve => setImmediate(resolve));
const joined = service.syncChannel('old');
release(['v']);
await sweep;
assert.deepEqual(await joined, ['v']);
assert.deepEqual(calls.map(a => a.slice(0, 2).join(' ')), ['channel list', 'memory sync', 'channel verify', 'analytics sync-reach']);
const manual = Promise.all([service.syncChannel('old'), service.syncChannel('old')]);
await new Promise(resolve => setImmediate(resolve));
assert.equal(calls.length, 5);
assert.deepEqual(calls.at(-1), ['memory', 'sync', '--max-results', '50', '--max-age', '0', '--', 'old']);
release([]);
await manual;
assert.equal(calls.length, 5);
console.log('PASS: stale-only sweep, independent areas, manual refresh and coalescing');
