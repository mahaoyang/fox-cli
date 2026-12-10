import assert from 'node:assert/strict';
import { createChannelMountAdapter } from '../server/infrastructure/channel-bridge/tool.mjs';
import { lastContextKey, normalizeMountsPatch, readMounts, resetInjectedMounts } from '../server/domain/session-mounts.mjs';
import { buildTransferContext } from '../server/application/sessions/transfer-context.mjs';
import { previewMessages } from '../shared/policies/history-preview.js';

const adapter = createChannelMountAdapter('/nonexistent');
const events = [];
const send = (channel, text, succeeded = true) => {
  const note = adapter.note(channel, lastContextKey(events, 'channel-bridge'));
  const _meta = note && succeeded ? { foxContextNotes: [{ contextId: 'channel-bridge', ...note }] } : undefined;
  events.push({ update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text }, ..._meta && { _meta } } });
};
send(null, '闲聊');
send({ channelId: 'a', channelName: '甲' }, '做甲');
send({ channelId: 'a', channelName: '甲' }, '继续');
send({ channelId: 'c', channelName: '丙' }, '失败的一轮', false);
send({ channelId: 'b', channelName: '乙' }, '做乙');
send(null, '收尾');
const notes = previewMessages(events).filter(message => message.role === 'status').map(message => message.text);
assert.deepEqual(notes, ['频道 · 甲 · a', '频道 · 乙 · b', '已取消关联频道 · b']);
assert.match(buildTransferContext({ events }).context, /频道 · 甲 · a → 频道 · 乙 · b → 已取消关联频道 · b/);
console.log('PASS: channel notes follow sent prompts and survive account transfer');

const { createPromptService } = await import('../server/application/tasks/prompt.mjs');
const entry = { events: [], workState: { mounts: { contexts: { 'channel-bridge': { channelId: 'a' } } } } };
let outgoing;
const service = createPromptService({
  runner: { start: (_id, _sessionId, _kind, run) => ({ promise: run() }) },
  conversations: new Map([['p', new Map([['s', entry]])]]),
  lifecycle: { isLocked: () => false },
  initializations: new Map(),
  cancellingPrompts: new Set(),
  mountContexts: new Map([['channel-bridge', { ...adapter, describe: context => 'channel_id: ' + context.channelId }]]),
  promptBlocks: async text => {
    entry.workState.mounts.contexts['channel-bridge'] = { channelId: 'b' };
    return [{ type: 'text', text }];
  },
  rpc: async (_id, _method, params) => { outgoing = params.prompt; return { stopReason: 'end_turn' }; },
  publish: () => {},
  saveConversations: () => {},
});
await service.start({ id: 'p' }, 's', { text: '做甲' }).promise;
assert.match(outgoing[0].text, /channel_id: a/);
assert.equal(lastContextKey(entry.events, 'channel-bridge'), 'a');
assert.equal(entry.workState.mounts.contexts['channel-bridge'].channelId, 'b');

{
  const lists = ids => ({ channelId: 'a', playlists: ids.map(id => ({ id, title: id })) });
  assert.equal(adapter.signature(lists(['y', 'x'])), adapter.signature(lists(['x', 'y'])), 'picking order does not re-inject');
  assert.equal(adapter.signature({ channelId: 'a', playlistId: 'x' }), 'a|x', 'single-playlist sessions keep their signature');
  assert.deepEqual(adapter.normalize({ channelId: 'a', playlistId: 'x', playlistTitle: '旧' }).playlists, [{ id: 'x', title: '旧' }]);
  const id = 'channel-bridge';
  const adapters = new Map([[id, adapter]]);
  const apply = (channel, existing) => normalizeMountsPatch({ contexts: { [id]: channel } }, existing, adapters);
  const allIds = Array.from({ length: 20 }, (_, index) => `list_${index}_${'x'.repeat(80)}`);
  const input = lists([...allIds, allIds[0], 'overflow']);
  const saved = apply({ ...input, playlists: [null, { id: 'x,y' }, ...input.playlists] });
  assert.deepEqual(saved.contexts[id].playlists, lists(allIds).playlists);
  const signature = adapter.signature(saved.contexts[id]);
  saved.injectedContexts[id] = signature;
  const restored = readMounts(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(restored, saved);
  assert.deepEqual(resetInjectedMounts(restored).contexts, saved.contexts);
  assert.deepEqual(normalizeMountsPatch({ selectedTools: [] }, restored).contexts, saved.contexts);
  assert.deepEqual(apply({ channelId: 'a', playlistId: 'old', playlists: [] }, restored).contexts[id].playlists, []);
  assert.equal(adapter.signature(lists([...allIds].reverse())), signature);
  assert.notEqual(adapter.signature(lists(allIds.slice(1))), signature);
  const { describeChannelMount } = await import('../server/infrastructure/channel-bridge/tool.mjs');
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const data = mkdtempSync(join(tmpdir(), 'fox-channel-'));
  try {
    const bin = join(data, 'channel-bridge', 'venv', ...process.platform === 'win32' ? ['Scripts', 'channel-bridge.exe'] : ['bin', 'channel-bridge']);
    mkdirSync(join(bin, '..'), { recursive: true });
    writeFileSync(bin, '');
    const mounted = describeChannelMount(data, lists(['x', 'y']));
    assert.match(mounted, /CONTRACT\.md/);
    assert.match(mounted, /playlist_id: x[\s\S]*playlist_id: y[\s\S]*--playlists/);
    assert.doesNotMatch(mounted, /--playlists x,y/);
    const refresh = describeChannelMount(data, lists(['x', 'y']), signature, { refresh: true });
    assert.match(refresh, /\[频道挂载\] a \(a\)[\s\S]*CONTRACT\.md[\s\S]*默认播放列表：x \(x\)、y \(y\)/);
    assert(refresh.length < mounted.length);
    assert.match(describeChannelMount(data, lists([]), 'a|x'), /作废/);
    assert.match(describeChannelMount(data, lists([]), signature), /作废/);
    assert.match(describeChannelMount(data, lists(['y']), signature), /替换此前的默认选择/);
    assert.doesNotMatch(describeChannelMount(data, lists([])), /播放列表/);
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
}
console.log('PASS: playlist defaults are order independent and read old sessions');
