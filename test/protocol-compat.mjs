import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createJsonLines } from '../server/infrastructure/rpc/json-lines.mjs';
import { createAcpTransport } from '../server/bootstrap/acp.mjs';
import { contentText } from '../shared/policies/content.js';

// Replay fragmented UTF-8 JSONL, multiple messages per read and unknown extensions.
for (const jsonrpc of [false, true]) {
  const child = new EventEmitter();
  child.stdin = new PassThrough(); child.stdout = new PassThrough();
  const packets = [], writes = [];
  child.stdin.on('data', chunk => writes.push(JSON.parse(chunk)));
  const wire = createJsonLines(child, message => packets.push(message), { jsonrpc });
  const pending = wire.request('initialize');
  assert.equal(writes[0].jsonrpc, jsonrpc ? '2.0' : undefined);
  const text = '中文 🦊\n# 标题\n\n```js\nconst x = 1;\n```\n| A | B |\n|---|---|\n|甲|乙|';
  const message = { method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } };
  const data = Buffer.from(JSON.stringify({ id: writes[0].id, result: { ready: true } }) + '\r\n' + JSON.stringify(message) + '\n' + JSON.stringify({ method: 'future/extension', params: {} }) + '\n');
  for (const byte of data) child.stdout.write(Buffer.from([byte]));
  assert.deepEqual(await pending, { ready: true });
  assert.equal(packets[0].params.update.content.text, text);
  assert.equal(packets[1].method, 'future/extension');
  const acpEvents = [], conversations = new Map([['p', new Map([['s', { events: [], session: {} }]])]]);
  const transport = createAcpTransport({ acpProcesses: new Map(), pending: new Map(), permissionRequests: new Map(), cancellingPrompts: new Set(), compactWaiters: new Map(), conversations, publish: (...args) => acpEvents.push(args) });
  transport.handleAcpLine('p', JSON.stringify(packets[0]));
  assert.equal(contentText(acpEvents[0][2].update.content), text);
  const waiting = wire.request('pending');
  child.emit('exit', 1);
  await assert.rejects(waiting, /断开/);
}
assert.equal(contentText([{type:'resource',resource:{text:'资源'}},{type:'diff',path:'x',oldText:'旧',newText:'新'}]), '资源\n\nx\n--- 原内容\n旧\n+++ 新内容\n新');
assert.match(contentText({type:'future_content',value:'未知'}), /未知/);
console.log('PASS: ACP/App Server UTF-8 fragmentation, JSONL framing, rich content preservation, unknown extensions and disconnect rejection');
