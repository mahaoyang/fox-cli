import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { previewMessages } from '../shared/policies/history-preview.js';
import { joinUserRuns } from '../public/features/conversation/user-runs.js';

const root = await fs.mkdtemp(path.join(tmpdir(), 'fox-experts-'));
const data = path.join(root, 'data');
let server, base;
async function boot() {
  server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DESKTOP: '0',
    FOX_DATA_DIR: data, FOX_HOME_MODE: 'isolated', HOST: '127.0.0.1', PORT: '0', FOX_FIXTURE_TURN_MS: '700' },
    stdio: ['ignore', 'pipe', 'inherit'] });
  const [ready] = await once(server.stdout, 'data');
  base = 'http://127.0.0.1:' + ready.toString().match(/FOX_READY:(\d+)/)[1] + '/api/';
}
async function shutdown() {
  server.kill();
  await once(server, 'exit');
  server = null;
}
async function api(route, input, method = input ? 'POST' : 'GET') {
  const response = await fetch(base + route, { method, body: JSON.stringify(input), headers: { 'Content-Type': 'application/json' } });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}
try {
  await boot();
  const imported = path.join(root, 'import');
  await fs.mkdir(imported);
  await fs.writeFile(path.join(imported, 'auth.json'), '{}');
  const profile = async name => (await api('instances', { name, provider: 'codex', codexPath: path.resolve('test/fixtures/codex.mjs'), importPath: imported })).instance.id;
  const main = await profile('导演'), target = await profile('剪辑');
  const a = 'instances/' + main, b = 'instances/' + target;
  const { sessionId, entry } = await api(a + '/sessions', {});
  const { sessionId: other } = await api(b + '/sessions', { cwd: entry.cwd });
  const configure = (route, sid, patch) => api(route + '/experts', { sessionId: sid, ...patch }, 'PATCH');
  const view = async () => (await api(a + '/experts?sessionId=' + sessionId)).roles.find(row => row.sessionId === other);
  const command = (action, input) => api(a + '/experts', { sessionId, action, ...input });
  await api(b + '/session-title', { sessionId: other, title: '剪辑' }, 'PATCH');
  await assert.rejects(command('list'), /主 Bot/);
  await configure(a, sessionId, { mainBot: true });
  assert.equal((await view()).name, '剪辑');
  assert.equal((await view()).capabilities.steer, true);
  assert.equal((await command('describe', { expertId: 'self' })).capabilities.client, 'codex');
  async function identity() {
    await api(a + '/prompt', { sessionId, text: 'read manager identity' });
    const snapshot = await api(a + '/select-session', { sessionId });
    return JSON.parse(previewMessages(snapshot.events).findLast(m => m.role === 'assistant').text);
  }
  assert.deepEqual(await identity(), { name: entry.title, description: '' });
  const invokeTool = args => api(a + '/prompt', { sessionId, text: 'test composer ' + JSON.stringify(args) });
  await invokeTool({ action: 'edit', edits: [
    { expertId: 'self', field: 'title', text: '总管' },
    { expertId: 'self', field: 'description', text: '统筹分工，检查结果。' },
  ] });
  assert.deepEqual(await identity(), { name: '总管', description: '统筹分工，检查结果。' });
  assert.equal((await command('describe', { expertId: 'self' })).name, '总管');
  await assert.rejects(command('start', { expertId: 'self', text: '循环' }), /唯一/);
  const description = '剪辑说明\n' + '视频流程'.repeat(4500);
  await configure(b, other, { description });
  await assert.rejects(configure(b, other, { description: '过期覆盖', previous: '' }), /更新/);
  await assert.rejects(configure(b, other, { description: 'x'.repeat(32001) }), /32000/);
  assert.equal((await command('describe', { expertId: (await view()).id })).description, description);
  const settingsTarget = (await view()).id;
  async function set(field, text, expertId = settingsTarget) {
    await invokeTool({ action: 'set', expertId, field, text });
    const snapshot = await api(a + '/select-session', { sessionId });
    return JSON.parse(previewMessages(snapshot.events).findLast(m => m.role === 'assistant').text);
  }
  const options = (field, expertId = settingsTarget) => command('settings', { expertId, field });
  assert.equal((await options()).options.model.value, 'model-a');
  assert.equal((await options('usage')).primary.usedPercent, 25);
  assert(!(await options()).fields.includes('toolOn'));
  await assert.rejects(options('tools'), /查询项/);
  await assert.rejects(command('set', { expertId: settingsTarget, field: 'model', text: 'model-b' }), /当前轮/);
  assert.equal((await set('model', 'model-b')).options.model.value, 'model-b');
  assert.equal((await set('model', 'model-b', 'self')).status, 'pending');
  for (let i = 0; i < 60 && (await options(undefined, 'self')).pending; i++) await delay(25);
  assert.equal((await options(undefined, 'self')).options.model.value, 'model-b');
  assert.equal((await set('autoCompact', 'true')).autoCompact, true);
  assert.equal((await set('threshold', '47')).threshold, 47);
  assert.equal((await options(undefined, 'self')).threshold, 47);
  await api('settings', { videoTools: true }, 'PATCH');
  assert.equal((await command('help', { topic: 'channel' })).topic, 'video');
  const catalog = await options('tools');
  assert(!catalog.some(tool => tool.path || tool.contractPath));
  const tool = catalog.find(tool => tool.available);
  if (tool) {
    assert((await set('toolOn', tool.id)).selectedTools.includes(tool.id));
    assert(!(await set('toolOff', tool.id)).selectedTools.includes(tool.id));
  }
  await api('settings', { videoTools: false }, 'PATCH');
  assert.equal((await options()).selectedTools, undefined);
  assert.equal((await command('help')).topics.video, undefined);
  const role = { name: '剪辑' };
  await api(a + '/prompt', { sessionId, text: 'delegate test' });
  const parent = await api(a + '/select-session', { sessionId });
  const response = previewMessages(parent.events).findLast(m => m.role === 'assistant');
  assert.match(response.text, /succeeded/);
  assert.match(response.text, /stream/);
  const expert = await view();
  assert.equal(expert.sessionId, other);
  assert.equal((await api('state')).instances.find(i => i.id === target).sessionId, other);

  await shutdown();
  await boot();
  assert.equal((await command('describe', { expertId: 'self' })).description, '统筹分工，检查结果。');
  assert.equal((await view()).capabilities.steer, null);
  const { jobId } = await command('start', { role: role.name, text: '继续' });
  await assert.rejects(command('start', { role: role.name, text: '并发重复' }), /正在处理/);
  await assert.rejects(command('cancel', { jobId: 'foreign' }), /不属于/);
  for (let i = 0; i < 30 && (await view()).lastJob.status === 'starting'; i++) await delay(30);
  await delay(100);
  const status = await command('status', { jobId });
  assert.equal(status.capabilities.steer, true);
  assert(status.canSteer && status.canCancel);
  await command('steer', { jobId, text: '插话' });
  const finished = await command('wait', { jobId });
  assert.equal(finished.status, 'succeeded');
  assert(!finished.canSteer && !finished.canCancel);
  assert.equal((await view()).sessionId, expert.sessionId);
  const worker = await api(b + '/select-session', { sessionId: expert.sessionId });
  assert.equal(worker.description, description);
  const messages = previewMessages(worker.events).filter(m => m.role === 'user');
  assert.deepEqual(messages.map(m => m.text), ['复核片段', '继续', '插话']);
  assert(messages.every(m => m.mainBot));
  assert.equal(joinUserRuns([...messages, { role: 'user', text: '插话' }]).followers.has(3), false);
  await api(a + '/select-session', { sessionId });
  await api(a + '/prompt', { sessionId, text: 'delegate and finish' });
  const continued = (await view()).lastJob;
  assert.notEqual(continued.jobId, jobId);
  assert.equal((await command('wait', { jobId: continued.jobId })).status, 'succeeded');
  assert.equal((await command('describe', { expertId: expert.id })).recentJobs[0].jobId, continued.jobId);
  assert.equal((await view()).sessionId, expert.sessionId);
  const history = await command('history', { expertId: expert.id });
  assert(history.messages.some(m => m.role === 'mainBot' && m.text === '复核片段'));
  assert(history.messages.some(m => m.role === 'assistant' && m.text.includes('stream')));
  const independent = await api(b + '/prompt', { sessionId: other, text: '独立检查字幕', async: true });
  let busy;
  for (let i = 0; i < 30; i++) {
    busy = (await command('tasks')).find(row => row.id === expert.id)?.tasks[0];
    if (busy?.text) break;
    await delay(10);
  }
  assert.equal(busy.source, 'independent');
  assert.equal(busy.canCancel, true);
  assert.equal(busy.cancelPolicy, 'independent');
  assert.equal((await view()).canStart, false);
  assert.equal(busy.canSteer, true);
  const live = await view();
  assert(live.canQueue && live.canDispatch && live.canSteer);
  assert.equal(live.steerJobId, independent.task.taskId);
  assert.equal(live.capabilities.model, 'model-b');
  assert.equal(busy.text, '独立检查字幕');
  assert.equal(busy.taskId, independent.task.taskId);
  await assert.rejects(command('cancel', { jobId: busy.taskId }), /不属于/);
  assert((await command('history', { expertId: expert.id })).messages.some(m => m.role === 'user' && m.text === '独立检查字幕'));
  await assert.rejects(command('edit', { expertId: expert.id, field: 'title', text: '冒充', authorized: true }), /当前轮/);
  const to = { expertId: expert.id };
  const direct = { ...to, jobId: live.steerJobId, text: '立即核对' };
  await assert.rejects(command('steer', { ...direct, jobId: 'stale' }), /当前独立回复/);
  assert.equal((await command('steer', direct)).status, 'accepted');
  assert.equal((await command('history', to)).messages.at(-1).role, 'mainBot');
  await assert.rejects(command('cancel', direct), /不属于/);
  await invokeTool({ ...to, action: 'cancel', jobId: busy.taskId });
  const afterStop = await api(a + '/select-session', { sessionId });
  const receipt = JSON.parse(previewMessages(afterStop.events).findLast(m => m.role === 'assistant').text);
  assert.equal(receipt.source, 'independent');
  assert.equal(receipt.jobId, busy.taskId);
  assert(['stopping', 'cancelled'].includes(receipt.status));
  for (let i = 0; i < 40 && !(await view()).canStart; i++) await delay(25);
  assert.equal((await view()).canStart, true);
  assert.equal((await api(b + '/tasks?sessionId=' + other + '&taskId=' + busy.taskId)).status, 'cancelled');
  await invokeTool({ ...to, action: 'pauseQueue' });
  assert.equal((await view()).canQueue, false);
  await assert.rejects(command('resumeQueue', to), /当前轮/);
  await assert.rejects(command('queue', { ...to, text: '不应发送' }), /暂停/);
  const enqueue = text => command('queue', { ...to, text, hold: true });
  const withdrawn = await enqueue('不要发送');
  assert(withdrawn.paused && withdrawn.canCancel && !withdrawn.canSteer);
  assert.equal((await command('cancel', withdrawn)).status, 'cancelled');
  const first = await enqueue('第一项');
  const second = await enqueue('第二项');
  assert.equal(second.position, 2);
  assert.equal((await view()).queued.length, 2);
  await assert.rejects(command('start', { ...to, text: '不能抢先' }), /正在处理/);
  await api(b + '/work-state', { sessionId: other, value: { queue: [{ id: 'priority', text: '用户优先' }] } }, 'PATCH');
  await invokeTool({ ...to, action: 'resumeQueue' });
  const pending = (await command('tasks', to))[0].tasks.filter(t => t.type === 'queue' && t.source === 'mainBot');
  assert.deepEqual(pending.map(t => t.jobId), [first.jobId, second.jobId]);
  assert.equal((await command('wait', first)).status, 'succeeded');
  const third = await command('queue', { ...to, text: '第三项' });
  assert.equal((await command('wait', third)).status, 'succeeded');
  assert.equal((await command('status', second)).status, 'succeeded');
  assert.equal((await command('status', first)).status, 'succeeded');
  const lastMessages = (await command('history', to)).messages.slice(-8);
  assert.deepEqual(lastMessages.map(m => m.role), ['user','assistant','mainBot','assistant','mainBot','assistant','mainBot','assistant']);
  assert.deepEqual(lastMessages.filter(m => m.role !== 'assistant').map(m => m.text), ['用户优先', '第一项', '第二项', '第三项']);
  assert.equal((await view()).queued.length, 0);
  await assert.rejects(command('steer', direct), /当前独立回复/);
  await invokeTool({ ...to, action: 'edit', field: 'title', text: '后期' });
  assert.equal((await view()).name, '后期');
  await invokeTool({ ...to, action: 'edit', field: 'description', text: '负责剪辑和调色' });
  assert.equal((await view()).description, '负责剪辑和调色');
  await configure(b, other, { description });
  await api(b + '/session-title', { sessionId: other, title: '剪辑' }, 'PATCH');
  for (let i = 0; i < 80 && (await command('tasks')).length; i++) await delay(25);
  assert.deepEqual(await command('tasks'), []);
  const same = await api(b + '/sessions', {});
  await api(b + '/session-title', { sessionId: same.sessionId, title: '剪辑' }, 'PATCH');
  await assert.rejects(command('start', { role: '剪辑', text: '测试' }), /重名/);
  const job = await command('start', { expertId: expert.id, text: '停止测试' });
  await command('cancel', job);
  assert.equal((await command('wait', job)).status, 'cancelled');
  await configure(b, same.sessionId, { mainBot: true });
  await assert.rejects(command('list'), /主 Bot/);
  const mains = async () => (await api('state')).instances.flatMap(item => item.conversations).filter(row => row.mainBot);
  assert.deepEqual((await mains()).map(row => row.sessionId), [same.sessionId]);
  await api(b + '/archive-session', { sessionId: same.sessionId });
  assert.equal((await mains()).length, 0);
  await api(b + '/resume-session', { sessionId: same.sessionId });
  assert.equal((await mains()).length, 0);
  await shutdown();
  const db = new DatabaseSync(path.join(data, 'sessions.sqlite'));
  db.prepare("UPDATE conversations SET metadata=json_set(metadata,'$.expertTask.status','running') WHERE session=?").run(other);
  db.prepare("UPDATE conversations SET metadata=json_set(metadata,'$.expertQueue',json(?)) WHERE session=?")
    .run(JSON.stringify([{ owner: main + '/' + sessionId, jobId: 'never-replay', status: 'queued', text: '遗留任务' }]), other);
  db.prepare("UPDATE conversations SET metadata=json_set(metadata,'$.expertOwner','legacy') WHERE session=?").run(same.sessionId);
  db.prepare("UPDATE conversations SET metadata=json_set(metadata,'$.expertRoles',json(?)) WHERE session=?")
    .run(JSON.stringify([{ id: 'legacy', profileId: target, sessionId: same.sessionId, instructions: '审片', sop: '检查字幕' }]), sessionId);
  db.close();
  await boot();
  assert.equal((await api(b + '/experts?sessionId=' + same.sessionId)).description, '审片\n\n检查字幕');
  assert.equal((await mains()).length, 0);
  const recovered = await api(b + '/select-session', { sessionId: other, connect: false });
  assert.equal(recovered.expertTask.status, 'unconfirmed');
  assert.equal(recovered.expertQueue, undefined);
  await configure(a, sessionId, { mainBot: true });
  assert.equal((await command('status', { jobId: 'never-replay' })).status, 'cancelled');
  await api(a + '/select-session', { sessionId, connect: true });
  const another = await profile('备用');
  const moved = await set('account', another);
  assert(moved.expertId.startsWith(another + '/'));
  assert.equal((await command('describe', { expertId: moved.expertId })).description, description);
  await assert.rejects(command('start', { expertId: settingsTarget, text: '过期编号' }), /唯一/);
  await set('account', target, moved.expertId);
  assert.equal(recovered.description, description);
  await configure(b, other, { description: '' });
  assert.equal((await api(b + '/experts?sessionId=' + other)).description, '');
  console.log('PASS: global manager, native delegation, long descriptions, duplicate names, cancellation, restart and reassignment');
} finally {
  if (server) await shutdown();
  await fs.rm(root, { recursive: true, force: true });
}
