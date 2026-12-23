import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { createCodexAdapter } from '../server/infrastructure/providers/codex.mjs';

const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.kill = () => child.emit('exit', 0);
const requests = [], updates = [], permissions = [], notifications = [];
const send = (method, params) => child.stdout.write(JSON.stringify({ method, params }) + '\n');
let itemOnlyCompaction = false;
let fail = false, autoComplete = false, noCompaction = false, legacyCompaction = false, number = 0, missingRollout = false, releaseModels;
createInterface({ input: child.stdin }).on('line', line => {
  const m = JSON.parse(line); requests.push(m);
  if (m.id == null || !m.method) return;
  const reply = result => child.stdout.write(JSON.stringify({ id: m.id, result }) + '\n');
  if (m.method === 'model/list') { releaseModels = () => reply({ data: [{ model: 'dynamic-model', displayName: 'Dynamic', isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{reasoningEffort:'low'},{reasoningEffort:'medium'},{reasoningEffort:'high'}] , serviceTiers: [{ id: 'priority', name: 'Fast', description: '2x speed' }] }, {model:'fast-model', displayName:'Fast', defaultReasoningEffort:'low', supportedReasoningEfforts:[{reasoningEffort:'low'}]}], nextCursor: null }); return; }
  if (m.method === 'thread/resume' && missingRollout) { child.stdout.write(JSON.stringify({id:m.id,error:{message:'no rollout found for thread id thread-1'}}) + '\n'); return; }
  if (m.method === 'thread/resume' && m.params.threadId === 'context-thread') { send('thread/tokenUsage/updated', {threadId:'context-thread',tokenUsage:{last:{totalTokens:50000},modelContextWindow:100000}}); return reply({thread:{id:'context-thread',turns:[]},model:'dynamic-model',cwd:'/work'}); }
  if (m.method === 'thread/start' || m.method === 'thread/resume') return reply({ thread: { id: 'thread-1', turns: [] }, model: 'dynamic-model', cwd: '/work' });
  if (m.method === 'turn/start') {
    const id = 'turn-' + ++number; send('turn/started', { threadId: 'thread-1', turn: { id } }); reply({ turn: { id } });
    if (autoComplete) setImmediate(() => send('turn/completed', { threadId: 'thread-1', turn: { id, status: fail ? 'failed' : 'completed', error: fail ? { message: 'intentional failure' } : null } }));
    return;
  }
  if (m.method === 'turn/interrupt') { reply({}); setImmediate(() => send('turn/completed', { threadId: 'thread-1', turn: { id: m.params.turnId, status: 'interrupted' } })); return; }
  if (m.method === 'thread/compact/start') {
    reply({}); setImmediate(() => {
      if (legacyCompaction) { send('thread/compacted', { threadId: 'thread-1' }); return; }
      send('turn/started', { threadId: 'thread-1', turn: { id: 'compact-turn' } });
      if (!noCompaction) send('item/completed', { threadId: 'thread-1', item: { id: 'compaction', type: 'contextCompaction' } });
      if (!itemOnlyCompaction) send('turn/completed', { threadId: 'thread-1', turn: { id: 'compact-turn', status: 'completed' } });
    }); return;
  }
  if (m.method === 'account/rateLimits/read') return reply({ rateLimits: { planType: 'plus', primary: { usedPercent: 30, windowDurationMins: 300 }, secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: 2000000000 } } });
  reply({});
});
const adapter = createCodexAdapter(child, { emit: p => updates.push(p), permission: p => permissions.push(p), notification: (method, params) => notifications.push({ method, params }) });
send('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 42 } } });
assert.equal(notifications.find(n => n.method === 'account/rateLimits/updated').params.rateLimits.primary.usedPercent, 42);
assert.equal(requests.filter(r => r.method === 'account/rateLimits/read').length, 0, 'quota notifications require no read request');
const init = await adapter.call('initialize'); assert.equal(init.agentInfo.name, 'Codex'); assert.equal(requests[0].jsonrpc, undefined); assert.ok(requests.some(r => r.method === 'initialized'));
const snapshot = await adapter.call('fox/modelOptions', { cached: true });
assert.equal(snapshot.configOptions[0].options.length, 0, 'model picker reads a snapshot without waiting for the network');
const session = await adapter.call('session/new', { cwd: '/work', _meta: { kiro: { policyPreset: ['allow-all'] } } });
assert.equal(session.configOptions[0].options.length, 0, 'slow model discovery does not block session creation');
releaseModels(); await new Promise(r => setImmediate(r));
assert.equal(notifications.find(n => n.method === 'fox/modelOptions').params.configOptions[0].currentValue, 'dynamic-model');
assert.equal((await adapter.call('fox/modelOptions')).configOptions[0].options[0].value, 'dynamic-model');
const preview = await adapter.call('fox/modelOptions', {cached:true,model:'fast-model',reasoningEffort:'high'});
assert.equal(preview.configOptions[0].currentValue,'fast-model');
assert.equal(preview.configOptions[0].options.find(o=>o.value==='dynamic-model').isDefault,true);
assert.equal(preview.configOptions[0].options.find(o=>o.value==='fast-model').isDefault,false);
assert.deepEqual(preview.configOptions[1].options.map(option=>option.value),['low']);
assert.equal(preview.configOptions[1].currentValue,'low');
await adapter.call('fox/setDefaultModel', { value: 'dynamic-model' });
assert.equal(updates.find(p => p.update.sessionUpdate === 'config_option_update').update.configOptions[0].options[0].value, 'dynamic-model');
assert.equal(requests.find(r => r.method === 'thread/start').params.approvalPolicy, 'never');
assert.equal(requests.find(r => r.method === 'thread/start').params.sandbox, 'danger-full-access');
await adapter.call('session/load', { sessionId: session.sessionId, nativeSessionId: 'thread-1', cwd: '/work', _meta: { kiro: { policyPreset: ['allow-all'] } } });
assert.equal(requests.find(r => r.method === 'thread/resume').params.approvalPolicy, 'never', 'trusted sessions retain approval policy on resume');
assert.equal(requests.find(r => r.method === 'thread/resume').params.sandbox, 'danger-full-access', 'trusted sessions retain full access on resume');
const fallbackSession = await adapter.call('session/new', { cwd: '/work', model: 'removed-model' });
assert.equal(requests.filter(r => r.method === 'thread/start').at(-1).params.model, 'dynamic-model');
assert.equal(fallbackSession.configOptions[0].currentValue, 'dynamic-model');
assert.equal(requests.filter(r => r.method === 'thread/start').at(-1).params.approvalPolicy, 'on-request');
assert.equal(requests.filter(r => r.method === 'thread/start').at(-1).params.sandbox, 'workspace-write');
const switched = await adapter.call('session/set_config_option', {sessionId:session.sessionId,configId:'model',value:'fast-model'});
assert.deepEqual(switched.configOptions[1].options.map(o=>o.value),['low']);
await assert.rejects(adapter.call('session/set_config_option', {sessionId:session.sessionId,configId:'reasoning_effort',value:'high'}));
await adapter.call('session/set_config_option', {sessionId:session.sessionId,configId:'model',value:'dynamic-model'});
const depthChanged = await adapter.call('session/set_config_option', {sessionId:session.sessionId,configId:'reasoning_effort',value:'high'});
assert.equal(depthChanged.configOptions[1].currentValue,'high');
await assert.rejects(adapter.call('session/set_config_option', {sessionId:session.sessionId,configId:'reasoning_effort',value:'max'}));
// Speed: standard is explicit so a /fast choice in config.toml cannot leak in; unsupported models drop back.
const speedOf = result => result.configOptions.find(o => o.id === 'speed');
const setOption = (configId, value) => adapter.call('session/set_config_option', { sessionId: session.sessionId, configId, value });
assert.equal(requests.find(r => r.method === 'thread/start').params.serviceTier, 'default');
assert.equal(speedOf(depthChanged).currentValue, 'standard');
assert.equal(speedOf(await setOption('speed', 'priority')).currentValue, 'priority');
await assert.rejects(setOption('speed', 'ultrafast'));
assert.equal(speedOf(await setOption('model', 'fast-model')), undefined);
assert.equal(speedOf(await setOption('model', 'dynamic-model')).currentValue, 'standard');
await setOption('reasoning_effort', 'high');
await setOption('speed', 'priority');
let settled = false;
const running = adapter.call('session/prompt', { sessionId: session.sessionId, prompt: [{ type:'text', text:'hello' },{type:'image',mimeType:'image/png',data:'aGVsbG8='},{type:'text',text:'after image'}] }).then(v => { settled = true; return v; });
await new Promise(r => setImmediate(r)); assert.equal(settled, false, 'turn/start response is not task completion');
assert.equal(requests.filter(r=>r.method==='turn/start').at(-1).params.effort,'high');
assert.equal(requests.filter(r=>r.method==='turn/start').at(-1).params.serviceTier,'priority');
await setOption('speed', 'standard');
send('item/completed', { threadId: 'thread-1', item: { id: 'auto-compaction', type: 'contextCompaction' } });
await new Promise(r => setImmediate(r));
assert.equal(settled, false, 'automatic compaction does not complete a running prompt');
assert.equal(updates.at(-1).update._meta.fox.kind, 'summarization_completed', 'automatic compaction publishes completion immediately');
const autoCompletionCount = updates.filter(p => p.update._meta?.fox?.kind === 'summarization_completed').length;
send('item/completed', { threadId: 'thread-1', item: { id: 'auto-compaction', type: 'contextCompaction' } });
assert.equal(updates.filter(p => p.update._meta?.fox?.kind === 'summarization_completed').length, autoCompletionCount, 'duplicate completion items are ignored');
assert.deepEqual(requests.filter(r=>r.method==='turn/start').at(-1).params.input.map(b=>b.type),['text','image','text']);
assert.equal(requests.filter(r=>r.method==='turn/start').at(-1).params.input[1].url,'data:image/png;base64,aGVsbG8=');
send('item/agentMessage/delta', { threadId: 'thread-1', itemId: 'msg-a', delta: '# Hello\n' });
send('item/agentMessage/delta', { threadId: 'thread-1', itemId: 'msg-a', delta: '**stream**' });
assert.ok(updates.some(p => p.update._meta?.fox?.kind === 'output_progress' && p.update._meta.fox.tokens > 0), 'streamed text reports live output tokens');
send('item/completed', { threadId: 'thread-1', item: { id: 'msg-a', type: 'agentMessage', text: '# Hello\n**stream**' } });
send('item/completed', { threadId: 'thread-1', item: { id: 'msg-a', type: 'agentMessage', text: '# Hello\n**stream**' } });
send('item/completed', { threadId: 'thread-1', item: { id: 'msg-b', type: 'agentMessage', text: 'second message' } });
assert.equal(updates.filter(p => p.update.sessionUpdate === 'agent_message_chunk').map(p => p.update.content.text).join(''), '# Hello\n**stream**second message', 'full snapshots and duplicate completed events do not duplicate text');
send('item/started', { threadId: 'thread-1', item: { id: 'cmd', type: 'commandExecution', command: 'git status', status: 'inProgress' } });
send('item/commandExecution/outputDelta', { threadId: 'thread-1', itemId: 'cmd', delta: 'first\n' });
assert.equal(updates.at(-1).update.outputDelta, 'first\n');
assert.equal(updates.at(-1).update.content, undefined, 'streamed command output transmits only the delta');
send('item/completed', { threadId: 'thread-1', item: { id: 'cmd', type: 'commandExecution', command: 'git status', cwd: '/tmp/project', status: 'completed', aggregatedOutput: 'first\nlast', exitCode: 0 } });
assert.equal(updates.at(-1).update.content[0].text, 'first\nlast');
assert.equal(updates.at(-1).update.cwd, '/tmp/project');
send('thread/tokenUsage/updated', { threadId: 'thread-1', tokenUsage: { total: { totalTokens: 99999 }, last: { totalTokens: 22560 }, modelContextWindow: 100000 } });
assert.equal(updates.at(-1).update._meta.fox.context.percentage, 12, 'context matches native Codex baseline normalization, never cumulative usage');
assert.deepEqual([updates.at(-1).update._meta.fox.context.used, updates.at(-1).update._meta.fox.context.remaining, updates.at(-1).update._meta.fox.context.size], [22560, 77440, 100000]);
assert.equal((await adapter.call('session/context', {sessionId:'thread-1'})).context.percentage, 12);
assert.equal((await adapter.call('_session/steer', { sessionId: 'thread-1', message: 'change direction' })).queued, true);
assert.equal(requests.find(r => r.method === 'turn/steer').params.expectedTurnId, 'turn-1');
child.stdout.write(JSON.stringify({ id: 700, method: 'item/commandExecution/requestApproval', params: { threadId: 'thread-1', command: 'touch file' } }) + '\n');
assert.equal(permissions.length, 1); adapter.answerPermission(700, { outcome: 'selected', optionId: 'decline' });
assert.deepEqual(requests.at(-1), { id: 700, result: { decision: 'decline' } });
child.stdout.write(JSON.stringify({ id: 701, method: 'item/tool/requestUserInput', params: { threadId: 'thread-1', questions: [{ id: 'choice', question: 'Which?' }] } }) + '\n');
assert.equal(permissions.at(-1).params.questions[0].id, 'choice'); adapter.answerPermission(701, { answers: { choice: { answers: ['first'] } } }); assert.deepEqual(requests.at(-1).result, { answers: { choice: { answers: ['first'] } } });
await adapter.call('session/cancel', { sessionId: 'thread-1' });
assert.equal((await running).stopReason, 'cancelled');
assert.equal(updates.filter(p => p.update._meta?.fox?.kind === 'turn_completion').at(-1).update._meta.fox.credits, undefined, 'Account quota is not attributed to individual turns');
assert.equal(requests.filter(r => r.method === 'account/rateLimits/read').length, 0, 'Turns do not sample account quota');
autoComplete = true; fail = true;
await assert.rejects(adapter.call('session/prompt', { sessionId: 'thread-1', prompt: [{ text: 'fail' }] }), /intentional failure/);
fail = false; assert.equal((await adapter.call('session/prompt', { sessionId: 'thread-1', prompt: [{ text: 'next' }] })).stopReason, 'end_turn');
assert.equal((await adapter.call('session/compact', { sessionId: 'thread-1' })).compacted, true);
itemOnlyCompaction = true;
let compactTimeout;
try {
  const result = await Promise.race([
    adapter.call('session/compact', { sessionId: 'thread-1' }),
    new Promise((_, reject) => { compactTimeout = setTimeout(() => reject(new Error('manual compaction remained pending after item completion')), 1000); })
  ]);
  assert.equal(result.compacted, true, 'completed compaction item settles manual operation without turn/completed');
} finally { clearTimeout(compactTimeout); }
noCompaction = true;
const delayed = adapter.call('session/compact', { sessionId: 'thread-1' });
await new Promise(resolve => queueMicrotask(resolve));
await adapter.call('session/cancel', { sessionId: 'thread-1' });
assert.equal((await delayed).stopReason, 'cancelled');
assert.equal(requests.filter(r => r.method === 'turn/interrupt' && r.params.turnId === 'compact-turn').length, 1);
itemOnlyCompaction = false;
 assert.equal((await adapter.call('session/compact', { sessionId: 'thread-1' })).compacted, false, 'completed turn without compaction item is not successful compaction');
legacyCompaction = true;
assert.equal((await adapter.call('session/compact', { sessionId: 'thread-1' })).compacted, true, 'legacy completion notification settles without waiting for a turn');
legacyCompaction = false;
send('thread/compacted', { threadId: 'thread-1' });
assert.equal(updates.at(-1).update._meta.fox.kind, 'summarization_completed', 'legacy automatic compaction also publishes completion');
// A transferred, unprompted thread may not have a durable rollout yet.
missingRollout = true;
await adapter.call('session/load', {sessionId:'transferred',cwd:'/work',allowEmpty:true});
await assert.rejects(adapter.call('session/load', {sessionId:'existing',cwd:'/work',allowEmpty:false}), /no rollout/);

missingRollout = false;
await adapter.call('session/load', {sessionId:'logical-context',nativeSessionId:'context-thread',cwd:'/work'});
assert.equal((await adapter.call('session/context',{sessionId:'logical-context'})).context.used,50000,'resume retains native usage delivered before response/alias registration');
await adapter.call('session/close',{sessionId:'logical-context'});
await adapter.call('session/set_config_option',{sessionId:'thread-1',configId:'model',value:'fast-model'});
assert.equal((await adapter.call('session/context',{sessionId:'thread-1'})).context,null,'model switch invalidates old-window usage');
autoComplete = false; const lost = adapter.call('session/prompt', { sessionId: 'thread-1', prompt: [{ text: 'disconnect' }] });
await new Promise(r => setImmediate(r)); child.emit('exit', 1); await assert.rejects(lost, /断开/);
child.stdin.end(); child.stdout.end();
assert.equal(requests.filter(r=>r.method==='turn/start').at(-1).params.serviceTier,'default');
console.log('PASS: Codex wire handshake, dynamic models, item streaming, deduplication, tools, context, steering, permissions, cancel, failure, compaction confirmation and disconnect');
