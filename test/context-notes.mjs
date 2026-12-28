import assert from 'node:assert/strict';
import { createChannelMountAdapter } from '../server/infrastructure/components/channel-bridge/tool.mjs';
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
  const { describeChannelMount, publishChannelDocuments } = await import('../server/infrastructure/components/channel-bridge/tool.mjs');
  const { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const data = mkdtempSync(join(tmpdir(), 'fox-channel-'));
  try {
    const bin = join(data, 'channel-bridge', 'venv', ...process.platform === 'win32' ? ['Scripts', 'channel-bridge.exe'] : ['bin', 'channel-bridge']);
    mkdirSync(join(bin, '..'), { recursive: true });
    writeFileSync(bin, '');
    assert.equal(describeChannelMount(data, lists(['x', 'y'])), null);
    publishChannelDocuments(data);
    const mounted = describeChannelMount(data, lists(['x', 'y']));
    assert.match(mounted, /\[频道\] a · 用时读 .*CONTRACT\.md\n默认播放列表：x、y$/);
    assert.doesNotMatch(mounted, /--playlists|WORKFLOWS/);
    const contract = readFileSync(join(data, 'channel-bridge', 'CONTRACT.md'), 'utf8');
    const workflows = readFileSync(join(data, 'channel-bridge', 'WORKFLOWS.md'), 'utf8');
    assert.match(contract, /用户指定优先[\s\S]*--user-confirmed[\s\S]*按任务读取/);
    assert.match(contract, /manifest --defaults/);
    assert.doesNotMatch(contract, /channel languages|请用户在频道管理调整/);
    assert.doesNotMatch(contract, /memory start|video publish|analytics report/);
    for (const [file, command] of [
      ['episodes.md', /memory start[\s\S]*memory rebind .*--from-video-id .*--video-id .*--apply/],
      ['publishing.md', /--reupload .*memory rebind[\s\S]*language_plan\.decisions[\s\S]*video publish/],
      ['assets.md', /asset list/],
      ['analytics.md', /analytics report/],
    ]) {
      const source = contract.split('\n').find(line => line.endsWith(file)).split(' · ').at(-1);
      assert(source.startsWith(join(data, 'channel-bridge', 'docs')));
      assert(contract.includes(source));
      assert(workflows.includes(source));
      assert.match(readFileSync(source, 'utf8'), command);
    }
    const entryFile = join(data, 'channel-bridge', 'CONTRACT.md');
    writeFileSync(entryFile, contract + '\n<!-- metadata lookup must not write -->\n');
    describeChannelMount(data, lists(['x', 'y']));
    assert.match(readFileSync(entryFile, 'utf8'), /metadata lookup must not write/);
    assert.match(describeChannelMount(data, lists([]), 'a|x'), /默认播放列表：无/);
    assert.match(describeChannelMount(data, lists([]), signature), /默认播放列表：无/);
    assert.match(describeChannelMount(data, lists(['y']), signature), /默认播放列表：y$/);
    assert.match(describeChannelMount(data, lists([]), 'b|z'), /已从 b 切换/);
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
}
console.log('PASS: playlist defaults are order independent and read old sessions');
