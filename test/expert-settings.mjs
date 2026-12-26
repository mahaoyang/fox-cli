import assert from 'node:assert/strict';
import { createExpertSettings } from '../server/application/sessions/expert-settings.mjs';
import { createChannelMountAdapter } from '../server/infrastructure/components/channel-bridge/tool.mjs';
import { normalizeMountsPatch } from '../server/domain/session-mounts.mjs';
import { createSessionEditActions } from '../server/application/sessions/edit-actions.mjs';
import { speedOptions } from '../shared/policies/speed.js';

const profile = { id: 'one', name: '制作', provider: 'codex' };
const worker = { sessionId: 'w', title: '剪辑', events: [], trustAllTools: true, workState: { draft: '不应泄漏' },
  session: { configOptions: [
    { id: 'model', currentValue: 'large', options: [{ value: 'large', _meta: { secret: '不应泄漏' } }] },
    { id: 'effort', type: 'select', currentValue: 'low', options: [{ value: 'low' }, { value: 'high' }] },
    ...speedOptions([{ id: 'priority' }]),
  ] } };
const instances = new Map([[profile.id, profile], ['two', { id: 'two', name: '备用', provider: 'claude' }]]);
const conversations = new Map([['one', new Map([['w', worker]])]]);
let video = false, reads = 0, changed = 0;
const service = {
  async getStatus() {
    reads++;
    return { channels: [{ id: 'visible', name: '频道', proxy: '不应泄漏' }, { id: 'old', status: 'archived' }] };
  },
  async listPlaylists(channel) {
    assert.equal(channel, 'visible');
    return { playlists: [{ id: 'p1', title: '视频' }, { id: 'p2', title: '教程' }] };
  },
};
const mountContexts = new Map([['channel-bridge', createChannelMountAdapter('', {}, service)]]);
const tools = [{ id: 'tool', name: 'video-studio', path: '不应泄漏' }, { id: 'other', name: '其他' }];
const edit = createSessionEditActions({ instances, conversations, lifecycle: { isLocked: () => false }, mountContexts, saveConversations: async () => {} });
const actions = {
  sessions(request) { return edit({ ...request, item: profile }); },
  async tasks({ input }) {
    if (input.action === 'stop') {
      assert.equal(input.toolCallId, 'task-1');
      return { status: 200, value: { requested: true } };
    }
    const option = worker.session.configOptions.find(o => o.id === input.configId);
    option.currentValue = input.value;
    return { status: 200 };
  },
};
const active = [{ toolCallId: 'task-1', title: '不应泄漏' }];
const api = createExpertSettings({ instances, conversations, mountContexts, actions: () => actions, cliThreshold: () => 60,
  listTools: () => tools, videoEnabled: () => video, notifyWork() { changed++; },
  acpProcesses: new Map([['one', { listBackgroundTasks: () => active }]]),
  sessions: { directory: () => [{ profile, worker }], visible: () => true, capabilities: () => ({ client: 'codex' }), occupied: () => false },
});
const invoke = (action, field, text) => api.execute({ profile, worker }, { action, field, text }, () => {});
const read = field => invoke('settings', field);
const set = (field, value) => invoke('set', field, value);
assert.deepEqual(await read('account'), [{ id: 'two', name: '备用', provider: 'claude' }]);
for (const field of ['tools', 'channel', 'playlists']) await assert.rejects(read(field), /查询项/);
for (const field of ['channel', 'toolOn', 'reset', 'trustAllTools', 'videoTools']) await assert.rejects(set(field, 'true'), /不可修改/);
assert.equal(reads, 0);
assert.equal((await set('effort', 'high')).options.effort.value, 'high');
assert.equal((await set('speed', 'priority')).options.speed.value, 'priority');
await assert.rejects(set('speed', 'warp'), /可用选项/);
await assert.rejects(set('threshold', '101'), /阈值/);
video = true;
for (const field of [undefined, 'channel', 'tools']) assert(!JSON.stringify(await read(field)).includes('不应泄漏'));
assert.equal((await read('channel')).length, 1);
await set('toolOn', 'other');
const attached = await set('channel', 'visible');
assert.deepEqual(attached.selectedTools, ['other', 'tool']);
await assert.rejects(set('playlists', 'p3'), /无效/);
assert.equal((await set('playlists', 'p1,p2')).contexts['channel-bridge'].playlists.length, 2);
const before = structuredClone(worker.workState);
const inFlight = set('channel', 'visible');
video = false;
await assert.rejects(inFlight, /已变化/);
assert.deepEqual(worker.workState, before);
assert.equal((await read()).contexts, undefined);
await assert.rejects(set('toolOff', 'other'), /不可修改/);
video = true;
assert.deepEqual((await set('channel', '')).selectedTools, ['other']);
assert.equal(changed, 4);
assert.equal(normalizeMountsPatch({}, worker.workState.mounts).contexts['channel-bridge'], undefined);
assert((await read()).fields.includes('stopBackground'));
await assert.rejects(set('stopBackground', 'absent'), /后台任务/);
assert.equal((await set('stopBackground', 'task-1')).requested, true);
active.push({ toolCallId: 'task-1' });
assert(!(await read()).fields.includes('stopBackground'));
await assert.rejects(set('stopBackground', 'task-1'), /重复/);
active.pop();
active[0].status = 'stopping';
await assert.rejects(set('stopBackground', 'task-1'), /正在停止/);
worker.workState.queue = [{ id: 'first', text: '第一条' }];
worker.workState.queueEnabled = false;
worker.expertQueue = [{ jobId: 'paused' }];
assert.equal((await read()).queuePaused, true);
await assert.rejects(set('compact', 'now'), /暂停/);
await assert.rejects(set('effort', 'low'), /暂停/);
assert.equal(worker.workState.queue.length, 1);
assert.equal(worker.workState.pendingModelOptions, undefined);
console.log('PASS: manager composer settings, live video boundary, scoped mounts, speed, effort and option validation');
