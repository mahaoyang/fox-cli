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
  const description = '剪辑说明\n' + '视频流程'.repeat(4500);
  await configure(b, other, { description });
  await assert.rejects(configure(b, other, { description: '过期覆盖', previous: '' }), /更新/);
  await assert.rejects(configure(b, other, { description: 'x'.repeat(32001) }), /32000/);
  assert.equal((await command('describe', { expertId: (await view()).id })).description, description);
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
  const { jobId } = await command('start', { role: role.name, text: '继续' });
  await assert.rejects(command('start', { role: role.name, text: '并发重复' }), /正在处理/);
  await assert.rejects(command('cancel', { jobId: 'foreign' }), /不属于/);
  for (let i = 0; i < 30 && (await view()).lastJob.status === 'starting'; i++) await delay(30);
  await delay(100);
  await command('steer', { jobId, text: '插话' });
  assert.equal((await command('wait', { jobId })).status, 'succeeded');
  assert.equal((await view()).sessionId, expert.sessionId);
  const worker = await api(b + '/select-session', { sessionId: expert.sessionId });
  assert.equal(worker.description, description);
  const messages = previewMessages(worker.events).filter(m => m.role === 'user');
  assert.deepEqual(messages.map(m => m.text), ['复核片段', '继续', '插话']);
  assert(messages.every(m => m.mainBot));
  assert.equal(joinUserRuns([...messages, { role: 'user', text: '插话' }]).followers.has(3), false);
  await api(a + '/select-session', { sessionId });
  await api(a + '/prompt', { sessionId, text: 'delegate and finish' });
  const abandoned = (await view()).lastJob;
  assert.notEqual(abandoned.jobId, jobId);
  assert.equal((await command('wait', { jobId: abandoned.jobId })).status, 'cancelled');
  assert.equal((await view()).sessionId, expert.sessionId);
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
  db.prepare("UPDATE conversations SET metadata=json_set(metadata,'$.expertOwner','legacy') WHERE session=?").run(same.sessionId);
  db.prepare("UPDATE conversations SET metadata=json_set(metadata,'$.expertRoles',json(?)) WHERE session=?")
    .run(JSON.stringify([{ id: 'legacy', profileId: target, sessionId: same.sessionId, instructions: '审片', sop: '检查字幕' }]), sessionId);
  db.close();
  await boot();
  assert.equal((await api(b + '/experts?sessionId=' + same.sessionId)).description, '审片\n\n检查字幕');
  assert.equal((await mains()).length, 0);
  const recovered = await api(b + '/select-session', { sessionId: other, connect: false });
  assert.equal(recovered.expertTask.status, 'unconfirmed');
  assert.equal(recovered.description, description);
  await configure(b, other, { description: '' });
  assert.equal((await api(b + '/experts?sessionId=' + other)).description, '');
  console.log('PASS: global manager, native delegation, long descriptions, duplicate names, cancellation, restart and reassignment');
} finally {
  if (server) await shutdown();
  await fs.rm(root, { recursive: true, force: true });
}
