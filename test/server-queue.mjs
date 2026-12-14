import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-server-queue-'));
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: directory, PORT: '0', HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let base;
try {
  const [ready] = await once(server.stdout, 'data');
  base = 'http://127.0.0.1:' + String(ready).match(/FOX_READY:(\d+)/)[1];
  async function api(route, data, method = data ? 'POST' : 'GET') {
    const response = await fetch(base + '/api/' + route, { method, headers: { 'content-type': 'application/json' }, body: data ? JSON.stringify(data) : undefined });
    const result = await response.json(); assert.ok(response.ok, JSON.stringify(result)); return result;
  }
  const { instance } = await api('instances', { simulation: true });
  const route = 'instances/' + instance.id;
  const first = await api(route + '/sessions', {});
  const sid = first.sessionId;
  const active = await api(route + '/prompt', { sessionId: sid, text: 'first task', queued: true, async: true, requestId: 'first-request' });
  await api(route + '/work-state', { sessionId: sid, value: { queue: [{ id: 'next', text: 'runs with no browser' }, { id: 'extra', text: 'second instruction' }], queueBase: [] } }, 'PATCH');
  // Saving pending work starts it by default; no browser resume is needed.
  // Creation and selection must not redirect the running queue.
  const second = await api(route + '/sessions', {});
  assert.notEqual(second.sessionId, sid);
  let profile;
  for (let n = 0; n < 750; n++) {
    profile = (await api('state')).instances[0];
    const row = profile.conversations.find(row => row.sessionId === sid);
    if (row.workState.queueConsumed?.includes('next') && !profile.tasks.length && !profile.queues.some(queue => queue.draining)) break;
    await delay(40);
  }
  const row = profile.conversations.find(row => row.sessionId === sid);
  assert.ok(row.workState.queueConsumed?.includes('next'), 'server continues queued task without SSE or a browser');
  assert.equal(profile.tasks.length, 0);
  const stored = await api(route + '/select-session', { sessionId: sid, connect: false });
  assert.ok(stored.events.some(packet => packet.update?.content?.text === 'runs with no browser\nsecond instruction'));
  assert.ok(stored.events.some(packet => packet.update?._meta?.kiro?.kind === 'steering_injected'), 'joined batch steered into active prompt');
  assert.ok(row.workState.queueConsumed.includes('extra'));
  assert.equal(typeof stored.historyVersion, 'string');
  const unchanged = await api(route + '/select-session', { sessionId: sid, connect: false, historyVersion: stored.historyVersion });
  assert.equal(Object.hasOwn(unchanged, 'events'), false, 'matching history version avoids transferring the event list');
  await api(route + '/prompt', { sessionId: sid, text: 'history changed after cache' });
  const changed = await api(route + '/select-session', { sessionId: sid, connect: false, historyVersion: stored.historyVersion });
  assert.notEqual(changed.historyVersion, stored.historyVersion);
  assert.ok(Array.isArray(changed.events), 'a stale cache revision receives a fresh event list');
  const duplicate = await api(route + '/prompt', { sessionId: sid, text: 'first task', queued: true, async: true, requestId: 'first-request' });
  assert.equal(duplicate.task.taskId, active.task.taskId);
  assert.equal(duplicate.task.status, 'succeeded');
  // Saving a stale queue snapshot cannot replay a dispatched task.
  const saved = await api(route + '/work-state', { sessionId: sid, value: { queue: [{ id: 'next', text: 'old value' }], queueBase: [] } }, 'PATCH');
  assert.equal(saved.workState.queue.length, 0);
  await api(route + '/queue', { sessionId: sid, action: 'pause' });
  await api(route + '/work-state', { sessionId: sid, value: { queue: [{id:'held',text:'/help'}], queueBase: [] } }, 'PATCH');
  const stopped = await api(route + '/queue', { sessionId: sid, action: 'wake' });
  assert.equal(stopped.enabled, false, 'automatic wake cannot override the stop button');
  assert.equal(stopped.workState.queue[0].id, 'held');
  assert.equal(stopped.workState.queueEnabled, false, 'stop intent is durable');
  await api(route + '/queue', { sessionId: sid, action: 'resume' });
  let resumed;
  for(let n=0;n<100;n++) {
    resumed = await api(route + '/queue', {sessionId:sid,action:'wake'});
    if(resumed.workState.queueConsumed?.includes('held') && !resumed.draining) break;
    await delay(20);
  }
  assert.ok(resumed.workState.queueConsumed?.includes('held'));
  assert.equal(resumed.enabled,true,'empty queue stays running');
  const previousTask = await api(route + `/tasks?sessionId=${sid}&taskId=next`);
  assert.equal(previousTask.status, 'succeeded');
  const helpTask = await api(route + `/tasks?sessionId=${sid}&taskId=held`);
  assert.equal(helpTask.kind, 'help');
  assert.equal(helpTask.status, 'succeeded');
  const pendingText = '旧任务 ⟦上传中:lost:photo.png⟧';
  const rejected = await fetch(`${base}/api/${route}/prompt`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: sid, text: pendingText }),
  });
  assert.equal((await rejected.json()).code, 'attachment_not_ready');
  await api(route + '/work-state', { sessionId: sid, value: { queue: [{ id: 'legacy-attachment', text: pendingText }] } }, 'PATCH');
  let blocked;
  for (let n = 0; n < 100; n++) {
    blocked = await api(route + '/queue', { sessionId: sid, action: 'wake' });
    if (blocked.pauseReason === 'attachment' && !blocked.draining) break;
    await delay(20);
  }
  assert.equal(blocked.pauseReason, 'attachment');
  assert.equal(blocked.workState.queue[0].text, pendingText, 'legacy work remains editable');
  await api(route + '/work-state', { sessionId: sid, value: { queue: [{ id: 'legacy-attachment', text: '/help' }] } }, 'PATCH');
  for (let n = 0; n < 100; n++) {
    blocked = await api(route + '/queue', { sessionId: sid, action: 'wake' });
    if (blocked.workState.queueConsumed?.includes('legacy-attachment') && !blocked.draining) break;
    await delay(20);
  }
  assert.ok(blocked.workState.queueConsumed?.includes('legacy-attachment'));
  assert.equal(blocked.pauseReason, null);
  console.log('PASS: detached server queue, independent creation, durable messages, request deduplication and stale queue saves');
} finally {
  server.kill(); await once(server, 'exit'); await fs.rm(directory, { recursive: true, force: true });
}
