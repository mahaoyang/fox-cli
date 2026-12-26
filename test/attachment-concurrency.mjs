import { clipboardImage } from './fixtures/clipboard-image.mjs';
import { readAttachmentToken } from '../shared/contracts/attachment.js';
import { listAttachments } from '../server/infrastructure/files/attachment-library.mjs';
import { readJson, writeJson } from '../server/infrastructure/persistence/json.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSessionLifecycle } from '../server/application/sessions/lifecycle.mjs';
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-attachment-races-'));
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: directory, PORT: '0', HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
try {
  // Storage mutations remain ordered with destructive operations but are not task barriers.
  const lifecycle = createSessionLifecycle({ listAttachments, readJson, writeJson, DATA: directory, instances: new Map([['p', {}]]), busy: () => true });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let entered = false;
  const upload = lifecycle.writeSession('p', 'a', () => gate);
  assert.equal(lifecycle.isLocked('p', 'a'), false);
  const archive = lifecycle.exclusive('p', () => { entered = true; }, { sessionId: 'a', allowBusy: true });
  assert.equal(lifecycle.isLocked('p', 'a'), true);
  assert.equal(lifecycle.isLocked('p', 'b'), false);
  await lifecycle.exclusive('p', () => {}, { sessionId: 'b', allowBusy: true });
  assert.equal(entered, false, 'same-session structural operation waits for storage');
  release(); await Promise.all([upload, archive]);
  assert.equal(entered, true);
  assert.equal(lifecycle.isLocked('p'), false);

  // A queued storage write cannot mask a profile barrier; rejection releases both.
  let releaseProfile;
  const profileGate = new Promise(resolve => { releaseProfile = resolve; });
  const profile = lifecycle.exclusive('p', () => profileGate, { allowBusy: true });
  const failedWrite = lifecycle.writeSession('p', 'a', () => { throw new Error('write failed'); });
  const rejection = assert.rejects(failedWrite, /write failed/);
  assert.equal(lifecycle.isProfileLocked('p'), true);
  assert.equal(lifecycle.isLocked('p', 'b'), true);
  releaseProfile();
  await Promise.all([profile, rejection]);
  assert.equal(lifecycle.isLocked('p'), false);
  await lifecycle.writeSession('p', 'a', () => {});

  const [ready] = await once(server.stdout, 'data');
  const base = 'http://127.0.0.1:' + String(ready).match(/FOX_READY:(\d+)/)[1];
  async function api(route, data, method = data ? 'POST' : 'GET') {
    const response = await fetch(base + '/api/' + route, { method, headers: { 'content-type': 'application/json' }, body: data ? JSON.stringify(data) : undefined });
    const result = await response.json(); assert.ok(response.ok, JSON.stringify(result)); return result;
  }
  const { instance } = await api('instances', { simulation: true });
  const route = `instances/${instance.id}`;
  const a = await api(route + '/sessions', {}), b = await api(route + '/sessions', {});
  await api(route + '/prompt', { sessionId: a.sessionId, text: 'background turn', queued: true, async: true, requestId: 'attachment-background' });
  const endpoint = sid => route + '/files?sessionId=' + encodeURIComponent(sid);
  await assert.rejects(api(endpoint(b.sessionId), { name:'note.txt', data:'YWJj' }), /原件路径/);
  const payload = clipboardImage('same.png');
  await assert.rejects(api(endpoint(b.sessionId), { ...payload, hash:'0'.repeat(64) }), /哈希校验/);
  await assert.rejects(api(endpoint(b.sessionId), { ...payload, hash:undefined }), /内容哈希/);
  await assert.rejects(api(endpoint(b.sessionId), { ...payload, name:'text.txt' }), /有效格式/);
  const [first, second, own] = await Promise.all([
    api(endpoint(b.sessionId), payload), api(endpoint(b.sessionId), payload), api(endpoint(a.sessionId), payload),
  ]);
  assert.equal(first.token, second.token, 'same-session concurrent uploads deduplicate');
  assert.ok(own.token, 'running session also accepts attachments');
  const state = (await api('state')).instances[0];
  assert.ok(state.activeSessionIds.includes(a.sessionId), 'uploads complete before background turn finishes');
  assert.equal(state.sessionId, b.sessionId, 'upload never changes selection');
  await api(route + '/cancel', { sessionId: a.sessionId });
  const probe = { ...payload, name:'renamed.png', data:undefined };
  assert.equal((await api(endpoint(b.sessionId),probe)).token,first.token);
  const original = readAttachmentToken(first.token).path;
  const edited = Buffer.from(payload.data,'base64');
  edited[edited.length - 1] ^= 1;
  await fs.writeFile(original,edited);
  assert.equal((await api(endpoint(b.sessionId),probe)).missing,true);
  const fresh = await api(endpoint(b.sessionId),payload);
  assert.notEqual(fresh.token,first.token);
  assert.deepEqual(await fs.readFile(original),edited);
  assert.deepEqual(await fs.readFile(readAttachmentToken(fresh.token).path),Buffer.from(payload.data,'base64'));
  console.log('PASS: per-session attachment storage, structural barriers, concurrent deduplication and uploads during replies');
} finally {
  server.kill(); await once(server, 'exit'); await fs.rm(directory, { recursive: true, force: true });
}
