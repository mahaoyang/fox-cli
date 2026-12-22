import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createDurableTaskStore } from '../server/infrastructure/durable-tasks/store.mjs';
import { createTaskLaunchEndpoint } from '../server/infrastructure/durable-tasks/endpoint.mjs';
import { createDurableTaskLaunch } from '../server/application/tasks/durable-launch.mjs';

if (process.platform !== 'linux') process.exit(0);
const file = fileURLToPath(import.meta.url);
const exec = promisify(execFile);
const profile = 'media-account', sessionId = 'media-session', toolId = 'video-studio';
const simulate = process.argv[2];
if (simulate === 'launcher') {
  const cwd = process.argv[3];
  const session = { sessionId, cwd, trustAllTools: true, workState: { mounts: { selectedTools: [toolId] } } };
  const launch = createDurableTaskLaunch({
    store: createDurableTaskStore(cwd),
    createEndpoint: createTaskLaunchEndpoint,
    getSession: () => session,
    isLocked: () => false,
    executionEnvironment: () => ({ PATH: process.env.PATH }),
    changed: (profileId, session) => assert.deepEqual([profileId, session], [profile, sessionId]),
  });
  const tools = new Map([[toolId, '视频制作']]);
  session.trustAllTools = false;
  assert.equal(await launch.forPrompt(profile, session, tools), undefined);
  assert.equal(await launch.forPrompt(profile, session, tools, { connection: true }), undefined);
  session.trustAllTools = true;
  process.send('ready');
  let grant, turn;
  process.on('message', async message => {
    if (message === 'activate') {
      turn = await launch.forPrompt(profile, session, tools, { connection: true });
      assert.equal(turn.text, undefined);
      grant = await launch.forPrompt(profile, session, tools);
      process.send({ command: grant.text.split('\n').at(-1) });
    }
    if (message?.declaration) {
      const signal = new AbortController().signal;
      await assert.rejects(launch.startForProvider(profile, 'other-session', message.declaration, signal), /已过期/);
      const task = await launch.startForProvider(profile, sessionId, message.declaration, signal);
      process.send(task.toolCallId);
    }
    if (message === 'revoke') {
      grant.dispose();
      turn.dispose();
      process.send('revoked');
    }
  });
  process.on('SIGTERM', async () => { await launch.close(); process.exit(0); });
} else {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-durable-test-'));
  const previewPath = path.join(cwd, 'preview-port');
  let launcher;
  const store = createDurableTaskStore(cwd);
  // A store indexes once, so read through a fresh one to see tasks the launcher added.
  const review = title => createDurableTaskStore(cwd).list(profile, sessionId).find(task => task.title === title);
  async function until(check) {
    for (let i = 0; i < 200; i++) {
      const result = await check();
      if (result) return result;
      await delay(60);
    }
    assert.fail('timed out awaiting worker state');
  }
  async function start() {
    launcher = spawn(process.execPath, [file, 'launcher', cwd], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    await once(launcher, 'message');
    const active = once(launcher, 'message');
    launcher.send('activate');
    const [{ command }] = await active;
    return declaration => new Promise((resolve, reject) => {
      const child = execFile('/bin/sh', ['-c', command], (error, stdout) => {
        if (error) reject(error);
        else resolve(JSON.parse(stdout));
      });
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify(declaration));
    });
  }
  async function quit(signal) {
    const done = once(launcher, 'exit');
    launcher.kill(signal);
    await done;
    launcher = undefined;
  }
  try {
    const register = await start();
    const preview = { requestId: randomUUID(), toolId, kind: 'preview', title: '视频预览', command: process.execPath, args: ['-e',
      `const http = require('node:http'), fs = require('node:fs');
       const server = http.createServer((req, res) => res.end('preview'));
       server.listen(0, '127.0.0.1', () => {
         fs.writeFileSync(${JSON.stringify(previewPath)}, String(server.address().port), {flag:'wx'});
         console.log('preview listening');
       });`] };
    await assert.rejects(register({ ...preview, toolId: 'unmounted' }), /未挂载/);
    const task = await register(preview);
    assert.equal(task.source, '视频制作');
    assert.equal(task.kind, 'preview');
    assert.equal((await register(preview)).toolCallId, task.toolCallId);
    const nativeReceipt = once(launcher, 'message');
    launcher.send({ declaration: preview });
    assert.equal((await nativeReceipt)[0], task.toolCallId, 'provider registration shares the same active scope and receipt');
    await assert.rejects(register({ ...preview, title: '另一个任务' }), /requestId/);
    const port = await until(async () => fs.readFile(previewPath, 'utf8').catch(() => ''));
    assert.equal(await (await fetch('http://127.0.0.1:' + port)).text(), 'preview');
    const revoke = once(launcher, 'message');
    launcher.send('revoke');
    await revoke;
    await assert.rejects(register(preview), /已过期/);
    assert.equal(store.blocks({ profileId: profile, sessionId }), true);
    assert.equal(store.blocks({ cwd }), true);
    assert.deepEqual(store.list('another-account', sessionId), []);
    assert.equal(store.operate(profile, 'other-session', task.toolCallId, 'stop'), undefined);
    await quit('SIGTERM');
    await until(() => review('视频预览').status === 'stopped');
    await assert.rejects(fetch('http://127.0.0.1:' + port), 'quitting Fox stops its tasks');

    const reRegister = await start();
    assert.equal((await reRegister(preview)).toolCallId, task.toolCallId, 'a retry never restarts a stopped task');
    const render = await reRegister({ requestId: randomUUID(), toolId, kind: 'render', title: '视频渲染', command: process.execPath, args: ['-e',
      "console.log(Buffer.alloc(100000, '.').toString() + 'render complete')"] });
    await until(() => review('视频渲染').status === 'completed');
    await fs.rm(previewPath);
    const orphan = await reRegister({ ...preview, requestId: randomUUID(), title: '第二个预览' });
    const orphanPort = await until(async () => fs.readFile(previewPath, 'utf8').catch(() => ''));
    await reRegister({ requestId: randomUUID(), toolId, kind: 'job', title: '手动停止', command: 'sleep', args: ['60'] });
    const manual = review('手动停止');
    assert.deepEqual(createDurableTaskStore(cwd).operate(profile, sessionId, manual.toolCallId, 'stop'), { requested: true });
    await until(() => review('手动停止').status === 'stopped');
    assert.equal(review('第二个预览').status, 'running');
    await quit('SIGKILL');
    // Reconstruct the store as a fresh Fox backend would.
    const recovered = createDurableTaskStore(cwd);
    await until(() => recovered.list(profile, sessionId).find(item => item.toolCallId === orphan.toolCallId).status === 'stopped');
    await assert.rejects(fetch('http://127.0.0.1:' + orphanPort), 'a killed backend leaves no tasks behind');
    assert.equal(recovered.blocks({ profileId: profile, sessionId }), false);
    const { output } = recovered.operate(profile, sessionId, render.toolCallId, 'output');
    assert.match(output, /render complete\n$/);
    assert.equal(Buffer.byteLength(output), 64 * 1024);
    console.log('PASS durable tasks: scoped launch, deduplicated receipts, tasks end with a graceful or killed backend, manual stop, recovered receipts and bounded output');
  } finally {
    if (launcher) await quit('SIGTERM');
    const cleanup = createDurableTaskStore(cwd);
    for (const task of cleanup.list(profile, sessionId)) cleanup.operate(profile, sessionId, task.toolCallId, 'stop');
    await until(() => !cleanup.blocks({ profileId: profile, sessionId }));
    await fs.rm(cwd, { recursive: true, force: true });
  }
}
