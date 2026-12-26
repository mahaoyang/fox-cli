import assert from 'node:assert/strict';
import { createChannelSync } from '../server/infrastructure/components/channel-bridge/sync.mjs';

const calls = [];
const fresh = new Date().toISOString();
const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const query = { start_date: '2020-01-01', end_date: today, max_results: 200, connection_revision: 1 };
const channels = [
  { id: 'old', last_sync_limit: 2, last_synced_at: fresh, connection_revision: 1,
    last_metrics_query: { ...query, video_ids: ['v'], youtube_channel_id: 'UC' }, status: 'active', youtube_channel_id: 'UC', oauth_token_path: 'token', last_metrics_at: fresh },
  { id: 'new', last_sync_limit: 50, connection_revision: 1,
    last_metrics_query: { ...query, video_ids: [], youtube_channel_id: 'UC2' }, status: 'active', youtube_channel_id: 'UC2', oauth_token_path: 'token', last_metrics_at: fresh, last_reach_at: fresh, last_synced_at: fresh },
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
assert.deepEqual(calls.map(a => a.slice(0, 2).join(' ')), ['channel list', 'memory sync', 'channel verify', 'analytics sync', 'analytics sync-reach']);
assert(calls.at(-1).includes('--no-create'));
const manual = Promise.all([service.syncChannel('old'), service.syncChannel('old')]);
await new Promise(resolve => setImmediate(resolve));
assert.equal(calls.length, 6);
assert.deepEqual(calls.at(-1), ['memory', 'sync', '--max-results', '50', '--max-age', '0', '--', 'old']);
release([]);
await manual;
assert.equal(calls.length, 6);
console.log('PASS: stale-only sweep, independent areas, manual refresh and coalescing');
