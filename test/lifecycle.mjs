import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const data = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-lifecycle-'));
const port = 14185;
let server;
async function boot() {
  server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: data, PORT: String(port), HOST: '127.0.0.1', FOX_IDLE_MS: '1300', FOX_GRACE_MS: '800' }, stdio: ['ignore', 'pipe', 'pipe'] });
  await once(server.stdout, 'data');
}
async function call(route, body, method = 'POST') {
  const res = await fetch(`http://127.0.0.1:${port}/api/${route}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  const result = await res.json(); assert(res.ok, JSON.stringify(result)); return result;
}
async function until(check) {
  for (let i = 0; i < 70; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 100)); }
  assert.fail('lifecycle condition timed out');
}
async function status(id) { return (await call('state', null, 'GET')).instances.find(i => i.id === id).status; }
const mock = path.join(data, 'kiro-mock');
await fs.writeFile(mock, `#!/usr/bin/env node
const fs=require('fs'), {spawn}=require('child_process');
const tool=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
fs.writeFileSync(process.env.HOME+'/pids.json',JSON.stringify([process.pid,tool.pid]));
require('readline').createInterface({input:process.stdin}).on('line',line=>{const q=JSON.parse(line);console.log(JSON.stringify({id:q.id,result:{agentCapabilities:{loadSession:true}}}));});
`, { mode: 0o700 });
try {
  await boot();
  const { instance } = await call('instances', { simulation: true });
  const route = `instances/${instance.id}`;
  // Creating a session no longer requires a preceding explicit start.
  const { sessionId } = await call(route + '/sessions');
  assert.equal(await status(instance.id), 'running');
  const controller = new AbortController();
  const response = await fetch(`http://127.0.0.1:${port}/api/events/${instance.id}`, { signal: controller.signal });
  await new Promise(r => setTimeout(r, 1600));
  assert.equal(await status(instance.id), 'running', 'attached browser retains process');
  controller.abort(); await response.body.cancel().catch(() => {});
  await until(async () => await status(instance.id) === 'stopped');
  assert.equal((await call(route + '/select-session', { sessionId })).sessionId, sessionId);
  assert.equal(await status(instance.id), 'running', 'selecting reconnects');
  server.kill(); await once(server, 'exit'); await boot();
  assert((await call('state', null, 'GET')).instances[0].conversations.some(s => s.sessionId === sessionId), 'restart retains session');
  await call(route + '/select-session', { sessionId });
  const { instance: real } = await call('instances', { kiroPath: mock });
  await Promise.all([call(`instances/${real.id}/start`), call(`instances/${real.id}/start`)]);
  const pids = JSON.parse(await fs.readFile(path.join(real.home, 'pids.json')));
  server.kill('SIGKILL'); await once(server, 'exit');
  const alive = async pid => {
    try { const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8'); return !stat.split(') ')[1].startsWith('Z '); } catch { return false; }
  };
  await until(async () => !(await Promise.all(pids.map(alive))).some(Boolean));
  await boot();
  assert.equal(await status(real.id), 'stopped');
  console.log('PASS: automatic connect, attached lease, idle recycle, reconnect, restart persistence, concurrent start and SIGKILL process-tree cleanup');
} finally {
  if (server?.exitCode === null && server?.signalCode === null) { server.kill(); await once(server, 'exit'); }
  await new Promise(r => setTimeout(r, 650));
  await fs.rm(data, { recursive: true, force: true });
}
