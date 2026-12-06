import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { beginConnection, clearConnection, connectionStatus } from '../public/modules/connection-state.js';
import { createCodexAdapter } from '../server/infrastructure/providers/codex.mjs';

// 1. Frontend connection-state: manual disconnect clears pending intents immediately.
{
  const profile = { id: 'p-conn', status: 'stopped' };
  const finishA = beginConnection(profile.id);
  const finishB = beginConnection(profile.id);
  assert.equal(connectionStatus(profile), 'connecting');
  clearConnection(profile.id);
  assert.equal(connectionStatus(profile), 'stopped');
  finishA();
  finishB();
  assert.equal(connectionStatus(profile), 'stopped');
}

// 2. Codex adapter: force settle unblocks a turn when proxy hangs and turn/interrupt never returns.
{
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.kill = () => child.emit('exit', 0);
  createInterface({ input: child.stdin }).on('line', line => {
    const m = JSON.parse(line);
    if (m.id == null || !m.method) return;
    const reply = result => child.stdout.write(JSON.stringify({ id: m.id, result }) + '\n');
    if (m.method === 'initialize') return reply({});
    if (m.method === 'config/read') return reply({ config: {} });
    if (m.method === 'model/list') return reply({ data: [{ model: 'gpt-5', displayName: 'GPT-5', isDefault: true }], nextCursor: null });
    if (m.method === 'thread/start') return reply({ thread: { id: 't-1', turns: [] }, model: 'gpt-5', cwd: '/work' });
    if (m.method === 'turn/start') return reply({ turn: { id: 'turn-1' } });
    // Intentionally never reply to turn/interrupt (simulating hung proxy).
  });
  const adapter = createCodexAdapter(child, { emit: () => {}, permission: () => {} });
  await adapter.call('initialize');
  const session = await adapter.call('session/new', { cwd: '/work' });
  const running = adapter.call('session/prompt', { sessionId: session.sessionId, prompt: [{ type: 'text', text: 'hang' }] });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(adapter.settleCancelledPrompt(session.sessionId), true);
  await assert.rejects(running, { code: 'result_unconfirmed' });
  await assert.rejects(adapter.call('session/prompt', { sessionId: session.sessionId, prompt: [] }), /已有运行任务/);
  child.stdout.write(JSON.stringify({ method: 'turn/completed', params: { threadId: session.sessionId, turn: { id: 'turn-1', status: 'interrupted' } } }) + '\n');
  const confirmed = adapter.call('session/prompt', { sessionId: session.sessionId, prompt: [] });
  child.stdout.write(JSON.stringify({ method: 'turn/completed', params: { threadId: session.sessionId, turn: { id: 'turn-1', status: 'interrupted' } } }) + '\n');
  assert.equal((await confirmed).stopReason, 'cancelled');
  child.stdin.end();
  child.stdout.end();
}

// 3. End-to-end backend: manual stop & proxy update never get blocked while connecting or hanging on a broken proxy.
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-manual-stop-'));
const proxy = path.join(dir, 'proxy.cjs');
const cli = path.join(dir, 'cli.cjs');
await fs.writeFile(proxy, `#!/usr/bin/env node
const fs = require('fs'), net = require('net');
if (process.argv[2] === 'check') process.exit(0);
const config = JSON.parse(fs.readFileSync(process.argv[4]));
fs.writeFileSync(process.env.HOME + '/proxy-pid', String(process.pid));
net.createServer(s => s.resume()).listen(config.inbounds[0].listen_port, '127.0.0.1');
`, { mode: 0o700 });
await fs.writeFile(cli, `#!/usr/bin/env node
const fs = require('fs');
if (process.argv[2] === 'settings') process.exit(0);
if (process.argv[2] === 'chat') { console.log('{}'); process.exit(0); }
const mode = () => fs.existsSync(process.env.HOME + '/cli-mode') ? fs.readFileSync(process.env.HOME + '/cli-mode', 'utf8').trim() : 'normal';
require('readline').createInterface({ input: process.stdin }).on('line', line => {
  const q = JSON.parse(line);
  if (q.method === 'initialize' && mode() === 'hang-init') return;
  if (q.method === 'session/load' && mode() === 'hang-load') return;
  if (q.method === 'session/prompt') return; // Never responds, ignores session/cancel
  if (q.method === 'session/cancel') return;
  const result = q.method === 'initialize'
    ? { agentCapabilities: { loadSession: true } }
    : q.method === 'session/new'
      ? { sessionId: 'sess-1', configOptions: [] }
      : q.method === 'session/load'
        ? { sessionId: q.params.sessionId, configOptions: [] }
        : {};
  console.log(JSON.stringify({ id: q.id, result }));
});
`, { mode: 0o700 });

let port;
const server = spawn(process.execPath, ['server.mjs'], {
  env: { ...process.env, FOX_DATA_DIR: dir, PORT: '0', HOST: '127.0.0.1', FOX_GRACE_MS: '60000' },
  stdio: ['ignore', 'pipe', 'pipe'],
});

async function api(route, body, method = body ? 'POST' : 'GET') {
  const response = await fetch(`http://127.0.0.1:${port}/api/` + route, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { ok: response.ok, status: response.status, data: await response.json() };
}
async function until(fn) {
  for (let i = 0; i < 80; i++) {
    if (await fn()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail('condition did not settle');
}

try {
  const [ready] = await once(server.stdout, 'data');
  port = Number(String(ready).match(/FOX_READY:(\d+)/)[1]);
  const { data: { instance } } = await api('instances', { name: 'proxy stall', kiroPath: cli, singboxPath: proxy });
  const route = `instances/${instance.id}`;
  assert.ok((await api(route, { proxyUri: 'hy2://secret@example.com:443' }, 'PATCH')).ok);

  // 3a. Manual stop while initialize is hung on broken proxy.
  await fs.writeFile(path.join(instance.home, 'cli-mode'), 'hang-init');
  const hungStart = api(route + '/start', {});
  await until(async () => fs.access(path.join(instance.home, 'proxy-pid')).then(() => true, () => false));
  const stopStarted = Date.now();
  const stopRes = await api(route + '/stop', {});
  assert.equal(stopRes.ok, true, `stop must succeed while connecting: ${JSON.stringify(stopRes.data)}`);
  assert.ok(Date.now() - stopStarted < 4000, 'manual stop must not wait for 120s RPC timeout');
  const startOutcome = await hungStart;
  assert.equal(startOutcome.ok, false, 'aborted start rejects cleanly');
  assert.equal((await api('state')).data.instances[0].status, 'stopped');

  // 3b. Force cancel and manual stop while prompt is hung and CLI ignores cancel.
  await fs.writeFile(path.join(instance.home, 'cli-mode'), 'normal');
  const created = await api(route + '/sessions', {});
  assert.ok(created.ok);
  const sid = created.data.sessionId;
  const hungPrompt = api(route + '/prompt', { text: 'stuck on broken proxy', sessionId: sid, requestId: 'cancel-stalled-prompt' });
  await until(async () => (await api('state')).data.instances[0].activeSessionIds.includes(sid));
  // First cancel + immediate second/force cancel settles promptly.
  assert.ok((await api(route + '/cancel', { sessionId: sid })).ok);
  assert.ok((await api(route + '/cancel', { sessionId: sid, force: true })).ok);
  const cancelled = await hungPrompt;
  assert.equal(cancelled.status, 502);
  assert.equal(cancelled.data.code, 'result_unconfirmed');
  await until(async () => (await api('state')).data.instances[0].activeSessionIds.length === 0);

  const overlap = await api(route + '/prompt', { text: 'must not overlap the unresolved task', sessionId: sid });
  assert.equal(overlap.ok, false);
  assert.match(overlap.data.error, /原任务尚未结束/);
  assert.ok((await api(route + '/stop', {})).ok);
  assert.ok((await api(route + '/select-session', { sessionId: sid, connect: true })).ok);
  const recoveredTask = await api(`${route}/tasks?sessionId=${sid}&taskId=cancel-stalled-prompt`);
  assert.equal(recoveredTask.data.status, 'unconfirmed');

  // Start another hung prompt, then manually disconnect (stop).
  const hungPrompt2 = api(route + '/prompt', { text: 'disconnect me', sessionId: sid });
  await until(async () => (await api('state')).data.instances[0].activeSessionIds.includes(sid));
  const stopPromptStarted = Date.now();
  const stopDuringPrompt = await api(route + '/stop', {});
  assert.equal(stopDuringPrompt.ok, true, 'manual stop succeeds during a hung prompt');
  assert.ok(Date.now() - stopPromptStarted < 4000, 'manual stop finishes promptly');
  const prompt2Outcome = await hungPrompt2;
  assert.equal(prompt2Outcome.ok, false);
  assert.equal(prompt2Outcome.data.code, 'result_unconfirmed');
  await until(async () => {
    const current = (await api('state')).data.instances[0];
    return current.status === 'stopped' && current.activeSessionIds.length === 0;
  });

  // 3c. Manual proxy pause (PATCH) while select-session (lifecycle.isLocked) is hung on session/load.
  await fs.writeFile(path.join(instance.home, 'cli-mode'), 'hang-load');
  const hungSelect = api(route + '/select-session', { sessionId: sid, connect: true });
  await new Promise(resolve => setTimeout(resolve, 250));
  const pauseProxy = await api(route, { proxyEnabled: false }, 'PATCH');
  assert.equal(pauseProxy.ok, true, `proxy update must succeed while select-session is hung: ${JSON.stringify(pauseProxy.data)}`);
  const selectOutcome = await hungSelect;
  assert.equal(selectOutcome.ok, false, 'hung select-session aborts when proxy is paused');
  assert.equal((await api('state')).data.instances[0].status, 'stopped');

  console.log('PASS: manual disconnect during hung connect/load/prompt, force cancel on stalled CLI/Codex, and proxy pause while locked');
} finally {
  server.kill();
  await once(server, 'exit');
  await fs.rm(dir, { recursive: true, force: true });
}
