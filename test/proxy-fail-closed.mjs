import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import http from 'node:http';
const run = promisify(execFile);
import { once } from 'node:events';
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-proxy-guard-'));
const proxy = path.join(dir, 'proxy.cjs'), cli = path.join(dir, 'cli.cjs');
await fs.writeFile(proxy, `#!/usr/bin/env node
const fs=require('fs'),net=require('net');
if(process.argv[2]==='check') process.exit(0);
const config=JSON.parse(fs.readFileSync(process.argv[4]));
fs.writeFileSync(process.env.HOME+'/proxy-pid',String(process.pid));
net.createServer(s=>{fs.appendFileSync(process.env.HOME+'/proxy-connections','connected\\n');s.destroy();}).listen(config.inbounds[0].listen_port,'127.0.0.1');
`, { mode: 0o700 });
await fs.writeFile(cli, `#!/usr/bin/env node
const fs=require('fs');
if(process.argv[2]==='settings') process.exit(0);
if(process.argv[2]==='chat') {console.log('{}');process.exit(0);}
fs.writeFileSync(process.env.HOME+'/cli-env',JSON.stringify(process.env));
require('readline').createInterface({input:process.stdin}).on('line',line=>{
const q=JSON.parse(line);if(q.method==='session/prompt')return;
const result=q.method==='initialize'?{agentCapabilities:{loadSession:true}}:q.method==='session/new'?{sessionId:'test-session',configOptions:[]}:{};
console.log(JSON.stringify({id:q.id,result}));});
`, { mode: 0o700 });
const port = 14220;
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: dir, PORT: String(port), HOST: '127.0.0.1', NO_PROXY: '*', no_proxy: '*', FOX_GRACE_MS: '60000' }, stdio: ['ignore', 'pipe', 'pipe'] });
async function api(route, body, method = body ? 'POST' : 'GET') {
  const response = await fetch(`http://127.0.0.1:${port}/api/` + route, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { ok: response.ok, data: await response.json() };
}
async function until(fn) {
  for (let i = 0; i < 80; i++) { if (await fn()) return; await new Promise(resolve => setTimeout(resolve, 50)); }
  assert.fail('state did not settle');
}
try {
  await once(server.stdout, 'data');
  const { data: { instance } } = await api('instances', { name: 'proxy guard', kiroPath: cli, singboxPath: proxy });
  const route = `instances/${instance.id}`;
  assert.ok((await api(route, { proxyUri: 'hy2://secret@example.com:443' }, 'PATCH')).ok);
  assert.ok((await api(route + '/sessions', {})).ok);
  const config = JSON.parse(await fs.readFile(path.join(instance.home, 'sing-box.json')));
  assert.deepEqual(config.outbounds.map(o => o.tag), ['proxy-out'], 'no direct outbound exists');
  assert.equal(config.route.final, 'proxy-out');
  const env = JSON.parse(await fs.readFile(path.join(instance.home, 'cli-env')));
  assert.equal(env.NO_PROXY, 'localhost,127.0.0.1,::1,[::1]'); assert.equal(env.no_proxy, env.NO_PROXY);
  assert.ok(!env.NO_PROXY.includes('*'), 'host wildcard bypass is discarded');
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) assert.equal(env[name], env.HTTP_PROXY);
  const local = http.createServer((req, res) => res.end('local-control-ok'));
  local.listen(0, '127.0.0.1'); await once(local, 'listening');
  const connections = () => fs.readFile(path.join(instance.home, 'proxy-connections'), 'utf8');
  try {
    const before = await connections();
    const response = await run('curl', ['--silent', '--show-error', '--fail', '--max-time', '2', `http://127.0.0.1:${local.address().port}/`], { env });
    assert.equal(response.stdout, 'local-control-ok');
    assert.equal(await connections(), before, 'local control requests do not enter the remote proxy');
    await assert.rejects(run('curl', ['--silent', '--show-error', '--fail', '--max-time', '2', 'http://fox-proxy-test.invalid/'], { env }));
    assert.ok((await connections()).length > before.length, 'external requests still enter the proxy and cannot fall back');
  } finally { local.close(); }
  const prompt = api(route + '/prompt', { sessionId: (await api('state')).data.instances[0].sessionId, text: 'keep running' });
  await until(async () => (await api('state')).data.instances[0].activeSessionIds.length === 1);
  const pid = Number(await fs.readFile(path.join(instance.home, 'proxy-pid')));
  process.kill(pid, 'SIGKILL');
  const failed = await prompt;
  assert.equal(failed.ok, false, 'proxy loss rejects active work');
  assert.equal(failed.data.code, 'result_unconfirmed', 'an active reply loses its acknowledgement on proxy exit');
  await until(async () => (await api('state')).data.instances[0].status === 'stopped');
  assert.deepEqual((await api('state')).data.instances[0].activeSessionIds, []);
  assert.ok((await api(route + '/start', {})).ok, 'explicit reconnect can restart proxy');
  const old = JSON.parse(await fs.readFile(path.join(instance.home, 'sing-box.json'))).inbounds[0].listen_port;
  assert.ok((await api(route, { proxyEnabled: false }, 'PATCH')).ok);
  assert.equal((await api('state')).data.instances[0].status, 'stopped', 'pausing disconnects old runtime');
  for (const action of ['start', 'login']) {
    const blocked = await api(route + '/' + action, {});
    assert.equal(blocked.ok, false); assert.match(blocked.data.error, /禁止直连/);
  }
  const blockedExit = await api(route + '/proxy-exit');
  assert.equal(blockedExit.ok, false); assert.match(blockedExit.data.error, /禁止直连/);
  assert.ok((await api(route, { proxyEnabled: true }, 'PATCH')).ok);
  assert.ok((await api(route + '/start', {})).ok);
  const current = JSON.parse(await fs.readFile(path.join(instance.home, 'sing-box.json'))).inbounds[0].listen_port;
  assert.notEqual(current, old, 'reconnection uses a fresh OS-assigned port');
  console.log('PASS: proxy-only outbound, loopback-only bypass lists, shared proxy environment, failure aborts replies, paused proxy blocks login/start/exit lookup and reconnect recovery');
} finally { server.kill(); await once(server, 'exit'); await fs.rm(dir, { recursive: true, force: true }); }
