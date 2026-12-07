import assert from 'node:assert/strict';
import { createChannelMountAdapter } from '../server/infrastructure/channel-bridge/tool.mjs';
import { lastContextKey } from '../server/domain/session-mounts.mjs';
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
