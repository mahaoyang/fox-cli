import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { createCodexAdapter } from '../server/providers/codex.mjs';

const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.kill = () => child.emit('exit', 0);
const requests = [], updates = [], permissions = [];
const send = (method, params) => child.stdout.write(JSON.stringify({ method, params }) + '\n');
let fail = false, autoComplete = false, noCompaction = false, number = 0;
createInterface({ input: child.stdin }).on('line', line => {
  const m = JSON.parse(line); requests.push(m);
  if (m.id == null || !m.method) return;
  const reply = result => child.stdout.write(JSON.stringify({ id: m.id, result }) + '\n');
  if (m.method === 'model/list') return reply({ data: [{ model: 'dynamic-model', displayName: 'Dynamic', isDefault: true }], nextCursor: null });
  if (m.method === 'thread/start' || m.method === 'thread/resume') return reply({ thread: { id: 'thread-1', turns: [] }, model: 'dynamic-model', cwd: '/work' });
  if (m.method === 'turn/start') {
    const id = 'turn-' + ++number; send('turn/started', { threadId: 'thread-1', turn: { id } }); reply({ turn: { id } });
    if (autoComplete) setImmediate(() => send('turn/completed', { threadId: 'thread-1', turn: { id, status: fail ? 'failed' : 'completed', error: fail ? { message: 'intentional failure' } : null } }));
    return;
  }
  if (m.method === 'turn/interrupt') { reply({}); setImmediate(() => send('turn/completed', { threadId: 'thread-1', turn: { id: m.params.turnId, status: 'interrupted' } })); return; }
  if (m.method === 'thread/compact/start') {
    reply({}); setImmediate(() => {
      send('turn/started', { threadId: 'thread-1', turn: { id: 'compact-turn' } });
      if (!noCompaction) send('item/completed', { threadId: 'thread-1', item: { id: 'compaction', type: 'contextCompaction' } });
      send('turn/completed', { threadId: 'thread-1', turn: { id: 'compact-turn', status: 'completed' } });
    }); return;
  }
  if (m.method === 'account/rateLimits/read') return reply({ rateLimits: { primary: { usedPercent: 30, windowDurationMins: 300 } } });
  reply({});
});
const adapter = createCodexAdapter(child, { emit: p => updates.push(p), permission: p => permissions.push(p) });
const init = await adapter.call('initialize'); assert.equal(init.agentInfo.name, 'Codex'); assert.equal(requests[0].jsonrpc, undefined); assert.ok(requests.some(r => r.method === 'initialized'));
const session = await adapter.call('session/new', { cwd: '/work', _meta: { kiro: { policyPreset: ['allow-all'] } } });
assert.equal(session.configOptions[0].options[0].value, 'dynamic-model'); assert.equal(requests.find(r => r.method === 'thread/start').params.approvalPolicy, 'never');
let settled = false;
const running = adapter.call('session/prompt', { sessionId: session.sessionId, prompt: [{ text: 'hello' }] }).then(v => { settled = true; return v; });
await new Promise(r => setImmediate(r)); assert.equal(settled, false, 'turn/start response is not task completion');
send('item/agentMessage/delta', { threadId: 'thread-1', itemId: 'msg-a', delta: '# Hello\n' });
send('item/agentMessage/delta', { threadId: 'thread-1', itemId: 'msg-a', delta: '**stream**' });
send('item/completed', { threadId: 'thread-1', item: { id: 'msg-a', type: 'agentMessage', text: '# Hello\n**stream**' } });
send('item/completed', { threadId: 'thread-1', item: { id: 'msg-a', type: 'agentMessage', text: '# Hello\n**stream**' } });
send('item/completed', { threadId: 'thread-1', item: { id: 'msg-b', type: 'agentMessage', text: 'second message' } });
assert.equal(updates.filter(p => p.update.sessionUpdate === 'agent_message_chunk').map(p => p.update.content.text).join(''), '# Hello\n**stream**second message', 'full snapshots and duplicate completed events do not duplicate text');
send('item/started', { threadId: 'thread-1', item: { id: 'cmd', type: 'commandExecution', command: 'git status', status: 'inProgress' } });
send('item/commandExecution/outputDelta', { threadId: 'thread-1', itemId: 'cmd', delta: 'first\n' });
send('item/completed', { threadId: 'thread-1', item: { id: 'cmd', type: 'commandExecution', command: 'git status', status: 'completed', aggregatedOutput: 'first\nlast', exitCode: 0 } });
assert.equal(updates.at(-1).update.content[0].text, 'first\nlast');
send('thread/tokenUsage/updated', { threadId: 'thread-1', tokenUsage: { total: { totalTokens: 99999 }, last: { totalTokens: 1200 }, modelContextWindow: 10000 } });
assert.equal(updates.at(-1).update._meta.fox.usagePercentage, 12, 'context uses the latest request, not cumulative usage');
assert.equal((await adapter.call('_session/steer', { sessionId: 'thread-1', message: 'change direction' })).queued, true);
assert.equal(requests.find(r => r.method === 'turn/steer').params.expectedTurnId, 'turn-1');
child.stdout.write(JSON.stringify({ id: 700, method: 'item/commandExecution/requestApproval', params: { threadId: 'thread-1', command: 'touch file' } }) + '\n');
assert.equal(permissions.length, 1); adapter.answerPermission(700, { outcome: 'selected', optionId: 'decline' });
assert.deepEqual(requests.at(-1), { id: 700, result: { decision: 'decline' } });
child.stdout.write(JSON.stringify({ id: 701, method: 'item/tool/requestUserInput', params: { threadId: 'thread-1', questions: [{ id: 'choice', question: 'Which?' }] } }) + '\n');
assert.equal(permissions.at(-1).params.questions[0].id, 'choice'); adapter.answerPermission(701, { answers: { choice: { answers: ['first'] } } }); assert.deepEqual(requests.at(-1).result, { answers: { choice: { answers: ['first'] } } });
await adapter.call('session/cancel', { sessionId: 'thread-1' });
assert.equal((await running).stopReason, 'cancelled');
autoComplete = true; fail = true;
await assert.rejects(adapter.call('session/prompt', { sessionId: 'thread-1', prompt: [{ text: 'fail' }] }), /intentional failure/);
fail = false; assert.equal((await adapter.call('session/prompt', { sessionId: 'thread-1', prompt: [{ text: 'next' }] })).stopReason, 'end_turn');
assert.equal((await adapter.call('session/compact', { sessionId: 'thread-1' })).compacted, true);
noCompaction = true; assert.equal((await adapter.call('session/compact', { sessionId: 'thread-1' })).compacted, false, 'completed turn without compaction item is not successful compaction');
autoComplete = false; const lost = adapter.call('session/prompt', { sessionId: 'thread-1', prompt: [{ text: 'disconnect' }] });
await new Promise(r => setImmediate(r)); child.emit('exit', 1); await assert.rejects(lost, /断开/);
child.stdin.end(); child.stdout.end();
console.log('PASS: Codex wire handshake, dynamic models, item streaming, deduplication, tools, context, steering, permissions, cancel, failure, compaction confirmation and disconnect');
