import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Readable } from 'node:stream';
import { createDeepseekAdapter } from '../server/infrastructure/providers/deepseek.mjs';
import { deepseekTransport, deepseekEvents } from '../server/infrastructure/providers/deepseek-http.mjs';
import { saveDeepseekCredentials, deepseekCredentials } from '../server/infrastructure/providers/deepseek-credentials.mjs';
import { quotaValues } from '../public/components/account-usage/adapters.js';
import { exportProfile, validateProfileEntry, restoreProfile } from '../server/infrastructure/files/profile-transfer.mjs';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-ds-'));
const stream = (deltas, finish = 'stop') => Readable.from([
  ...deltas.map(delta => `data: ${JSON.stringify({ choices: [{ delta }] })}\r\n\r\n`),
  `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }], usage: { prompt_tokens: 10, total_tokens: 20, prompt_cache_hit_tokens: 1, prompt_cache_miss_tokens: 9, completion_tokens: 10 } })}\n\n`,
  'data: [DONE]\n\n',
]);
let adapter, server;
try {
  const packets = [], calls = [], responses = [];
  let pendingApproval, trusted = false;
  const background = [];
  const make = directory => createDeepseekAdapter({ apiKey: 'test', directory, startBackgroundTask: async (id, declaration, signal) => {
    signal.throwIfAborted();
    background.push({ id, declaration });
    return { task: 'registered' };
  }, trustSession: () => trusted, emit: p => packets.push(p), permission: p => { pendingApproval = p; }, request: async (route, body, signal) => {
    calls.push({ route, body: structuredClone(body) });
    const result = responses.shift();
    if (typeof result === 'function') return result(signal);
    if (result instanceof Error) throw result;
    return result || stream([{ content: 'hello' }]);
  } });
  adapter = make(path.join(root, 'sessions'));
  const init = await adapter.call('initialize');
  assert.equal(init.agentCapabilities.loadSession, true);
  const created = await adapter.call('session/new', { cwd: root });
  const sid = created.sessionId;
  assert.equal(calls.length, 0, 'initialize and new session perform no remote request');
  responses.push(stream([{ reasoning_content: 'consider' }, { content: 'answer' }]));
  await adapter.call('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: 'first' }] });
  assert.equal(calls.length, 1, 'one ordinary prompt, no supplementary query');
  const context = (await adapter.call('session/context', { sessionId: sid })).context;
  assert.equal(context.used, 20);
  assert.equal(context.size, 1048576);
  assert.equal(context.percentage, 20 / 1048576 * 100);
  assert.equal(context.percentageEstimated, true);
  assert(packets.some(p => p.update._meta?.fox?.context?.percentage === context.percentage));
  assert(packets.some(p => p.update.sessionUpdate === 'agent_thought_chunk'));
  const thoughtId = packets.find(p => p.update.sessionUpdate === 'agent_thought_chunk').update.messageId;
  const answerId = packets.find(p => p.update.sessionUpdate === 'agent_message_chunk').update.messageId;
  assert.notEqual(thoughtId, answerId, 'thought and answer must not overwrite the same transcript node');
  for (const messageId of [thoughtId, answerId]) assert(packets.some(p => p.update._meta?.fox?.kind === 'message_completed' && p.update._meta.fox.messageId === messageId));
  responses.push(stream([{ content: 'second' }]));
  await adapter.call('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: 'next' }] });
  assert.equal(calls[1].body.messages[1].reasoning_content, 'consider', 'reasoning round-trips alongside tool-enabled requests');
  await adapter.call('session/close', { sessionId: sid });
  assert.equal((await adapter.call('session/load', { sessionId: sid })).sessionId, sid);
  assert.deepEqual((await adapter.call('session/context', { sessionId: sid })).context, context, 'latest request usage survives reload and is not accumulated across turns');
  const other = make(path.join(root, 'other'));
  await assert.rejects(other.call('session/load', { sessionId: sid }), /当前账号没有此会话/); other.kill();
  responses.push(stream([{ tool_calls: [{ index: 0, id: 'call1', function: { name: 'write_file', arguments: '{"path":"sample.txt","content":"ok"}' } }] }], 'tool_calls'));
  const toolTurn = adapter.call('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: 'write' }] });
  while (!pendingApproval) await new Promise(resolve => setImmediate(resolve));
  assert.equal(fs.existsSync(path.join(root, 'sample.txt')), false, 'tool waits for permission');
  adapter.answerPermission(pendingApproval.id, { optionId: 'accept' }); pendingApproval = null;
  await toolTurn;
  assert.equal(fs.readFileSync(path.join(root, 'sample.txt'), 'utf8'), 'ok');
  assert.equal(calls.at(-1).body.messages.at(-1).role, 'tool');
  assert.equal(calls.at(-1).body.messages.at(-1).tool_call_id, 'call1');
  trusted = true;
  for (let step = 0; step < 101; step++) responses.push(stream([{ tool_calls: [{ index: 0, id: `long-${step}`, function: { name: 'read_file', arguments: '{"path":"sample.txt"}' } }] }], 'tool_calls'));
  responses.push(stream([{ content: 'long task complete' }]));
  const longStart = calls.length;
  const longResult = await adapter.call('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: 'long task' }] });
  assert.equal(longResult.stopReason, 'end_turn');
  assert.equal(calls.length - longStart, 102, 'tool results continue past 100 rounds without restarting the user turn');
  assert.equal((await adapter.call('session/context', { sessionId: sid })).context.used, 20, 'tool rounds replace usage rather than accumulate it');
  trusted = false;
  const rate = Object.assign(new Error('DeepSeek 429: rate limit'), { rpcRejected: true });
  responses.push(rate);
  const count = calls.length;
  await assert.rejects(adapter.call('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: 'limited' }] }), /429/);
  assert.equal(calls.length, count + 1, 'rate limiting never triggers retry');
  const saved = JSON.parse(fs.readFileSync(path.join(root, 'sessions', sid + '.json')));
  assert(!JSON.stringify(saved).includes('limited'), 'explicit first-request rejection does not duplicate input on manual retry');
  responses.push(signal => new Promise((resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const stopped = adapter.call('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: 'stop' }] });
  while (responses.length) await new Promise(resolve => setImmediate(resolve));
  await adapter.call('session/cancel', { sessionId: sid });
  assert.equal((await stopped).stopReason, 'cancelled');
  trusted = true;
  responses.push(stream([{ tool_calls: [{ index: 0, id: 'recover1', function: { name: 'read_file', arguments: '{"path":"sample.txt"}' } }] }], 'tool_calls'), rate);
  const retryPrompt = [{ type: 'text', text: 'recover this turn' }];
  await assert.rejects(adapter.call('session/prompt', { sessionId: sid, prompt: retryPrompt }), /429/);
  await adapter.call('session/prompt', { sessionId: sid, prompt: retryPrompt });
  assert.equal(calls.at(-1).body.messages.filter(m => m.role === 'user' && JSON.stringify(m.content).includes('recover this turn')).length, 1, 'manual retry resumes recorded tool progress without duplicating the instruction');
  assert.equal(calls.at(-1).body.messages.at(-1).tool_call_id, 'recover1');
  fs.writeFileSync(path.join(root, 'large.txt'), 'large-file-signature\n' + '字'.repeat(20000));
  responses.push(
    stream([{ tool_calls: [{ index: 0, id: 'large-read', function: { name: 'read_file', arguments: '{"path":"large.txt"}' } }] }], 'tool_calls'),
    stream([{ tool_calls: [{ index: 0, id: 'recall-large', function: { name: 'search_history', arguments: '{"query":"large-file-signature"}' } }] }], 'tool_calls'),
    stream([{ content: 'found it' }]),
  );
  await adapter.call('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: 'archive and find' }] });
  const remembered = calls.at(-1).body.messages;
  const pagedOutput = remembered.find(message => message.tool_call_id === 'large-read').content;
  assert(pagedOutput.length < 4500, 'large output is bounded before first model submission');
  assert.match(remembered.at(-1).content, /large-file-signature/);
  const details = (await adapter.call('session/context', { sessionId: sid })).context;
  assert.equal(details.requestUsage.cacheRead, 1);
  assert.equal(details.turnUsage.requests, 3);
  assert.equal(details.turnUsage.output, 30);
  assert.equal(details.used, 20, 'latest window and cumulative turn usage remain separate');
  const declaration = { requestId: '813cf334-3287-480f-aa5e-2ee883b8e640', toolId: 'video-studio', kind: 'job', title: 'Render', command: 'true', args: [] };
  responses.push(stream([{ tool_calls: [{ index: 0, id: 'background-1', function: { name: 'start_background_task', arguments: JSON.stringify(declaration) } }] }], 'tool_calls'));
  await adapter.call('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: 'register background job' }] });
  assert.deepEqual(background, [{ id: sid, declaration }]);
  assert.equal(calls.at(-1).body.messages.at(-1).content, '{"task":"registered"}');
  responses.push(stream([{ content: 'compact summary' }]));
  assert.equal((await adapter.call('session/compact', { sessionId: sid })).compacted, true);
  assert.equal((await adapter.call('session/context', { sessionId: sid })).context, null, 'compaction invalidates the pre-summary usage');
  responses.push(stream([{ content: 'resumed' }]));
  await adapter.call('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: 'continue' }] });
  assert.match(calls.at(-1).body.messages[0].content, /compact summary/);
  const aged = await adapter.call('session/new', { cwd: root });
  const agedPrompt = text => adapter.call('session/prompt', { sessionId: aged.sessionId, prompt: [{ type: 'text', text }] });
  for (let i = 0; i < 8; i++) await agedPrompt(`history ${i} ${'内容'.repeat(3900)}`);
  responses.push(Object.assign(new Error('summary unavailable'), { status: 503 }), stream([{ content: 'foreground answer' }]));
  await agedPrompt('continue despite summary failure');
  assert.deepEqual(calls.at(-2).body.messages.map(message => message.role), ['system', 'user']);
  assert.equal(calls.at(-2).body.tools, undefined);
  assert.match(calls.at(-2).body.messages[1].content, /## user\nhistory 0/);
  assert.match(calls.at(-1).body.messages[0].content[0].text, /history 0/, 'failed maintenance keeps history available');
  const beforeBackoff = calls.length;
  await agedPrompt('one more turn');
  assert.equal(calls.length - beforeBackoff, 1, 'failed automatic summaries back off');
  const blocked = await adapter.call('session/new', { cwd: root });
  const blockedFile = path.join(root, 'sessions', `${blocked.sessionId}.json`);
  await adapter.call('session/close', { sessionId: blocked.sessionId });
  const blockedState = JSON.parse(fs.readFileSync(blockedFile, 'utf8'));
  blockedState.context = { requestUsage: { cacheRead: 0, uncachedInput: 20000 } };
  blockedState.messages = Array.from({ length: 4 }, (_, i) => [
    { role: 'user', content: `q${i}` },
    { role: 'assistant', content: '', tool_calls: [{ id: `read-${i}`, type: 'function', function: { name: 'read_file', arguments: '{"path":"sample.txt"}' } }] },
    { role: 'tool', tool_call_id: `read-${i}`, content: 'o'.repeat(12000) },
  ]).flat();
  fs.writeFileSync(blockedFile, JSON.stringify(blockedState));
  fs.writeFileSync(blockedFile.replace(/\.json$/, '.pages'), 'page directory is unavailable');
  const blockedStart = calls.length;
  await adapter.call('session/prompt', { sessionId: blocked.sessionId, prompt: [{ type: 'text', text: 'continue without paging' }] });
  assert.equal(calls.length - blockedStart, 1);
  assert.equal(calls.at(-1).body.messages[2].content.length, 12000, 'a failed page write preserves the history and sends the prompt');
  responses.push(Readable.from([JSON.stringify({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '12.30', topped_up_balance: '10.00', granted_balance: '2.30' }] })]));
  const { data } = await adapter.call('account/usage');
  assert.equal(quotaValues('deepseek', data).bottom, '¥12.30');
  await adapter.call('session/set_config_option', { sessionId: sid, configId: 'model', value: 'deepseek-v4-pro' });
  assert.equal((await adapter.call('session/context', { sessionId: sid })).context, null, 'model switching invalidates old usage');
  saveDeepseekCredentials(root, 'secret');
  assert.equal(deepseekCredentials(root).apiKey, 'secret');
  assert.equal(fs.statSync(path.join(root, '.deepseek', 'auth.json')).mode & 0o777, 0o600);
  const exported = exportProfile({ provider: 'deepseek', name: 'ds' }, root);
  await restoreProfile(validateProfileEntry(exported), path.join(root, 'restored'));
  assert.equal(deepseekCredentials(path.join(root, 'restored')).apiKey, 'secret');
  // Real HTTP exercises framing, status mapping, no retries and Authorization.
  let requests = 0;
  server = http.createServer((req, res) => { requests++; assert.equal(req.headers.authorization, 'Bearer example'); res.writeHead(429, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'rate limit' } })); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const transport = deepseekTransport({ apiKey: 'example', baseUrl: `http://127.0.0.1:${server.address().port}` });
  await assert.rejects(transport.request('/chat/completions', { model: 'test' }), e => e.rpcRejected && e.status === 429);
  assert.equal(requests, 1); transport.close();
  let tunnels = 0;
  server.on('connect', (req, socket) => { tunnels++; assert.equal(req.headers.authorization, undefined, 'API key never goes to CONNECT proxy'); socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); });
  const proxied = deepseekTransport({ apiKey: 'example', proxy: `http://127.0.0.1:${server.address().port}` });
  await assert.rejects(proxied.request('/chat/completions', {}), /代理连接失败/);
  assert.equal(tunnels, 1, 'proxy failure does not fall back to direct access'); proxied.close();
  const broken = deepseekEvents(Readable.from(['data: {"choices":[{"delta":{"content":"partial"}}]}\n']));
  await assert.rejects(async () => { for await (const _ of broken) {} }, { code: 'result_unconfirmed', message: /中断/ });
  console.log('PASS: DeepSeek streaming, reasoning history, local tools/approval, account-isolated persistence, cancel, compact, balance, secrets and no retries');
} finally { adapter?.kill(); if (server) await new Promise(resolve => server.close(resolve)); fs.rmSync(root, { recursive: true, force: true }); }
