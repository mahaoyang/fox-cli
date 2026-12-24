import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const data = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-simulation-'));
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: data, PORT: '14179', HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
async function call(route, body = {}, method = 'POST') {
  const res = await fetch(`http://127.0.0.1:14179/api/${route}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body) });
  const value = await res.json(); assert.equal(res.ok, true, JSON.stringify(value)); return value;
}
try {
  await once(server.stdout, 'data');
  const { instance } = await call('instances', { name: '模拟', simulation: true, importPath: '/does-not-exist' });
  const route = `instances/${instance.id}`;
  assert.equal(instance.simulation, true);
  const { init } = await call(route + '/start'); assert.equal(init.agentInfo.name, '模拟测试');
  assert.match((await call(route + '/usage')).usage.planName, /模拟测试/);
  const { sessionId } = await call(route + '/sessions');
  const cwd = JSON.parse(await fs.readFile(path.join(data, "session-workspaces.json"), "utf8"))[sessionId];
  assert.equal(path.dirname(cwd), path.join(data, "workspace", "projects"));
  await fs.rmdir(cwd);
  const streamController = new AbortController();
  const stream = await fetch(`http://127.0.0.1:14179/api/events/${instance.id}`, { signal: streamController.signal });
  const reader = stream.body.getReader();
  let promptFinished = false, chunks = 0, streamedText = '';
  const prompt = call(route + '/prompt', { sessionId, text: 'hello' }).then(result => { promptFinished = true; return result; });
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (chunks < 2) {
      const { value, done } = await reader.read();
      assert.equal(done, false, 'SSE must stay connected during the reply');
      buffer += decoder.decode(value, { stream: true });
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const event = buffer.slice(0, end); buffer = buffer.slice(end + 2);
        if (!event.startsWith('event: acp-update\n')) continue;
        const packet = JSON.parse(event.split('\ndata: ')[1]);
        if (packet.update?.sessionUpdate !== 'agent_message_chunk') continue;
        assert.equal(promptFinished, false, 'Text chunks must arrive before the prompt response');
        chunks++; streamedText += packet.update.content.text;
      }
    }
  } finally { streamController.abort(); await reader.cancel().catch(() => {}); }
  assert.ok(streamedText.length > 0);
  const result = await prompt; assert.equal(result.result.stopReason, 'end_turn');
  assert.ok((await fs.stat(cwd)).isDirectory(), "sending restores a deleted managed workspace");
  const selected = await call(route + '/select-session', { sessionId });
  assert.match(selected.events.filter(e => e.update.sessionUpdate === 'agent_message_chunk').map(e => e.update.content.text).join(''), /模拟/);
  assert.equal((await call(route + '/history', undefined, 'GET')).sessions.length, 0);
  await call(route + '/archive-session');
  await call(route + '/resume-session', { sessionId });
  await call(route + '/select-session', { sessionId });
  const compactStarted = Date.now();
  const compactResult = await call(route + '/compact', { sessionId });
  assert.equal(compactResult.status, 'completed');
  assert.ok(Date.now() - compactStarted >= 2900, 'simulation compression takes at least three seconds');
  const interrupted = call(route + '/prompt', { sessionId, text: '测试停止与插话', queued: true });
  await new Promise(resolve => setTimeout(resolve, 200));
  const steering = await call(route + '/steer', { sessionId, text: '补充一个要求' });
  assert.equal(steering.result.queued, true);
  let steered;
  for (let attempt = 0; attempt < 50; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    steered = await call(route + '/select-session', { sessionId });
    if (steered.events.some(event => event.update._meta?.kiro?.kind === 'steering_injected')) break;
  }
  assert.ok(steered.events.some(event => event.update._meta?.kiro?.kind === 'steering_queued'));
  assert.ok(steered.events.some(event => event.update._meta?.kiro?.kind === 'steering_injected'));
  const steeringReply = steered.events.filter(event => event.update.sessionUpdate === 'agent_message_chunk').map(event => event.update.content.text).join('');
  assert.ok(steeringReply.length > 0);
  const cancel = await call(route + '/cancel', { sessionId });
  assert.equal(cancel.requested, true);
  assert.equal((await interrupted).result.stopReason, 'cancelled');
  const stopped = await call(route + '/select-session', { sessionId });
  assert.ok(stopped.events.some(event => event.update.content?.text === '补充一个要求'));
  assert.equal((await call(route + '/prompt', { sessionId, text: '停止后继续对话' })).result.stopReason, 'end_turn');

  await call(route + '/stop');
  const offline = (await call('state', {}, 'GET')).instances.find(item => item.id === instance.id);
  assert.ok(offline.conversations.some(entry => entry.sessionId === sessionId));
  await call(route + '/start');
  const reconnected = await call(route + '/select-session', { sessionId });
  assert.ok(reconnected.events.length > 0);
  assert.equal(reconnected.disconnected, undefined);
  await call(route + '/archive-session', { sessionId });
  await call(route + '/delete-session', { sessionId, cleanWorkspace: true });
  assert.equal((await call(route + '/history', undefined, 'GET')).sessions.length, 0);
  await call(route + '/stop');
  await call(route, {}, 'DELETE');
  assert.equal((await call('state', undefined, 'GET')).instances.length, 0);
  console.log('PASS: simulation create, connect, streamed reply, end_turn, history, resume, compact, managed directory cleanup, steering, cancellation, continued conversation and delete');
} finally { server.kill(); await once(server, 'exit'); await fs.rm(data, { recursive: true, force: true }); }
