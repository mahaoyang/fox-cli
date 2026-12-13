import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createToolsService } from '../server/infrastructure/tools/index.mjs';
import { createTurnTiming } from '../server/application/runtime/turn-timing.mjs';

const events = [];
let time = 0;
const timing = createTurnTiming(event => events.push(event), () => time);
const first = timing.start('p', 's');
time = 300;
first.sent();
const second = timing.start('p', 'other');
second.sent();
time += 10000;
timing.received('p', 'other', 'tool_call');
timing.received('p', 's', 'session_info_update');
time += 6000;
timing.received('p', 's', 'agent_message_chunk');
first.finish();
second.finish();
assert.ok(events.some(e => e.event === 'loop-delay'));
assert.deepEqual(events.filter(e => e.event === 'stage-end').map(e => [e.stage, e.durationMs, e.sessionId]), [
  ['prepare', 300, 's'], ['first-update', 16000, 's'],
]);

const turn = timing.start('p', 'summary', 'claude');
const send = (kind, fields) => timing.received('p', 'summary', kind, fields);
send('tool_call', { toolCallId: 'old' });
turn.sent();
for (const text of ['private', 'text']) send('agent_message_chunk', { messageId: 'm', content: { text } });
send('agent_thought_chunk', { content: { text: 'private thought' } });
send('tool_call', { toolCallId: 'a' });
send('tool_call_update', { toolCallId: 'a' });
send('tool_call_update', { toolCallId: 'b' });
send('agent_message_chunk', { content: { text: 'ok' } });
send('agent_message_chunk', { content: { text: '!' } });
time += 450;
turn.finish('returned');
const summaries = events.filter(e => e.event === 'turn-summary');
assert.deepEqual(summaries.map(e => [e.toolCalls, e.replyMessages]), [[0, 1], [1, 0], [2, 2]]);
assert.equal(summaries[2].replyLength, 14);
assert.equal(summaries[2].elapsedMs, 450);
assert.equal(summaries[2].provider, 'claude');
assert.ok(summaries[2].version);
assert.doesNotMatch(JSON.stringify(events), /private/);

const DATA = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-tool-'));
try {
  const tools = createToolsService({ DATA });
  await fs.writeFile(path.join(DATA, 'SKILL.md'), '# Tool\nExample tool description');
  const { tool } = tools.add({ path: DATA });
  tools.setDefaultTools({ id: tool.id, enabled: true });
  const ids = [tool.id];
  assert.deepEqual(await tools.listForPrompt(ids), tools.list(ids));
  await fs.writeFile(path.join(DATA, 'CONTRACT.md'), 'Updated tool description');
  assert.equal((await tools.listForPrompt(ids))[0].description, 'Updated tool description');
  assert.deepEqual(await tools.listForPrompt([]), []);
  for (const raw of ['{', 'null', '{"tools":{},"defaultTools":42}', JSON.stringify({ tools: [null, tool], defaultTools: [' ' + tool.id] })]) {
    await fs.writeFile(path.join(DATA, 'tools.json'), raw);
    assert.deepEqual(await tools.listForPrompt(ids), tools.list(ids));
  }
} finally { await fs.rm(DATA, { recursive: true, force: true }); }
console.log('PASS: concurrent turn timing and async mounted tool refresh');
