import assert from 'node:assert/strict';
import { UnconfirmedResultError } from '../shared/contracts/errors.js';
import { setImmediate } from 'node:timers/promises';
import { createSessionRunner } from '../server/foundation/task-runner.mjs';
import { createQueueService } from '../server/application/queues/controller.mjs';
import { createSessionEditActions } from '../server/application/sessions/edit-actions.mjs';
import { mergeQueue } from '../shared/policies/queue.js';
{
  const [a, b, c, compact] = ['a', 'b', 'c', '/compact'].map(text => ({ id: text, text }));
  const edited = { ...a, text: 'updated' };
  assert.deepEqual(mergeQueue([a, b], [edited, b, c], [compact, a, b]), [compact, edited, b, c]);
  assert.deepEqual(mergeQueue([a, b], [a, b, c], [a, compact, b]), [a, compact, b, c]);
  assert.deepEqual(mergeQueue([a, b], [b, a], [compact, a, b]), [compact, b, a]);
  assert.deepEqual(mergeQueue([a, b], [a, b], [b, a]), [b, a]);
  assert.deepEqual(mergeQueue([], [a, a, c], [compact]), [compact, a, c]);
}
const operations = [], events = [];
let queue, release, cancelled = false, compactError = false, compactStatus = 'completed';
const runner = createSessionRunner({ onChange: task => queue?.taskChanged(task) });
const item = { id: 'p', provider: 'kiro' }, entry = { sessionId: 's', workState: { queue: [{ id: 'c', kind: 'compact', text: '自动压缩' }, { id: 'a', text: 'first' }, { id: 'b', text: 'second' }] } };
const conversations = new Map([['p', new Map([['s', entry]])]]);
queue = createQueueService({
  runner, instances: new Map([['p', item]]), conversations, lifecycle: { isLocked: () => false },
  initializations: new Map([['p', { agentCapabilities: { _meta: { fox: { extensionMethods: ['compact'] } } } }]]), operation: () => 'compact', saveConversations() {}, publish: (...args) => events.push(args),
  modelService: { change: async () => {} },
  compactService: { run: () => runner.start('p', 's', 'compact', async () => { operations.push('compact'); if (compactError) throw new Error('RPC timeout'); entry.workState.compactionBlocked = true; return { status: compactStatus }; }).promise },
  promptService: { start: (_item, sid, data) => runner.start('p', sid, 'prompt', async () => { operations.push(data.text); if (data.text === 'lost reply') throw new UnconfirmedResultError(new Error('pipe closed')); data.onAccepted?.(); return { stopReason: cancelled ? 'cancelled' : 'end_turn' }; }) },
});
const active = runner.start('p', 's', 'prompt', () => new Promise(resolve => { release = resolve; }));
await setImmediate();
queue.resume('p', 's'); queue.resume('p', 's');
assert.deepEqual(operations, [], 'queue cannot interrupt a running reply');
release({ stopReason: 'end_turn' }); await active.promise;
for (let n = 0; n < 30 && entry.workState.queue.length; n++) await setImmediate();
assert.deepEqual(operations, ['compact', 'first\nsecond']);
await setImmediate();
assert.equal(queue.busy('p'), false);
assert.deepEqual(entry.workState.queueConsumed, ['c', 'a', 'b']);
assert.deepEqual(mergeQueue([], [{ id: 'a', text: 'stale' }], [], entry.workState.queueConsumed), [], 'late save cannot replay consumed entry');
assert.deepEqual(mergeQueue([{ id: 'x', text: 'old' }], [{ id: 'x', text: 'edited' }], [{ id: 'x', text: 'old' }, { id: 'y', text: 'other window' }]), [{ id: 'x', text: 'edited' }, { id: 'y', text: 'other window' }]);
cancelled = true;
entry.workState.queue = [{ id: 'd', text: 'cancel me' }, { id: 'e', text: 'must remain' }];
queue.resume('p', 's');
for (let n = 0; n < 10; n++) await setImmediate();
assert.deepEqual(entry.workState.queue.map(e => e.text), []);
assert.equal(queue.snapshot('p', 's').enabled, true);
assert.ok(events.some(([, type]) => type === 'queue'));
// A queued compression must suppress another automatic compression before the next prompt.
entry.workState = { queue: [{ id: 'compact-again', kind: 'compact', text: '压缩' }, { id: 'after', text: 'after compact' }], autoCompact: true };
queue.resume('p', 's');
for (let n = 0; n < 30; n++) await setImmediate();
assert.deepEqual(operations.slice(-2), ['compact', 'after compact']);
assert.deepEqual(entry.workState.queue, [], 'accepted messages leave the queue');
// Dispatch alone must not trigger automatic compression or query context.
cancelled = false;
entry.workState = { queue: [{ id: 'send-only', text: 'send without editing' }], autoCompact: true, threshold: 1, compactionBlocked: false };
queue.resume('p', 's');
for (let n = 0; n < 30; n++) await setImmediate();
assert.equal(operations.at(-1), 'send without editing');
assert.deepEqual(entry.workState.queue, [], 'send must not require a context RPC or start automatic compression');
console.log('PASS: server-owned FIFO, priority compression, non-interruption, deduplication, stale-save protection and terminal handoff');

for (const outcome of ['failed', 'unconfirmed', 'throw', 'cancelled']) {
 compactError = outcome === 'throw'; compactStatus = outcome;
 entry.workState = { queue: [{id:'compact-'+outcome,kind:'compact',text:'/compact'}, {id:'after-'+outcome,text:'after '+outcome}] };
 queue.resume('p','s');
 for (let n=0;n<30;n++) await setImmediate();
 assert.deepEqual(entry.workState.queue.map(value=>value.text), [], outcome);
 assert.equal(queue.snapshot('p','s').enabled,true);
 assert.equal(operations.at(-1),'after '+outcome);
}
assert.ok(entry.events.some(packet => packet.update?.sessionUpdate === 'fox_compaction' && packet.update.error === 'RPC timeout'), 'failed compaction remains visible in history without blocking the queue');
console.log('PASS: failed, unconfirmed and rejected compaction release queue; terminal handoffs');

entry.workState = { queue: [{ id: 'lost', text: 'lost reply' }] };
queue.resume('p', 's');
for (let n = 0; n < 30; n++) await setImmediate();
assert.equal(entry.workState.lastQueueResult.status, 'unconfirmed');
assert.deepEqual(entry.workState.queue, []);
assert.deepEqual(mergeQueue([], [{ id: 'lost', text: 'lost reply' }], [], entry.workState.queueConsumed), []);
assert.equal(operations.filter(text => text === 'lost reply').length, 1);
assert.ok(entry.events.some(packet => packet.update?.content?.text?.includes('请求结果待核实')));

// Idle is not a pause. A real pause is retained even without queued work and
// survives a reconnect snapshot; an explicit resume clears it.
assert.equal(queue.snapshot('p', 's').pauseReason, null);
entry.workState.queue = [];
queue.pause('p', 's');
assert.equal(queue.list('p')[0].pauseReason, 'user');
queue.resume('p', 's');
for (let n = 0; n < 5; n++) await setImmediate();
assert.equal(queue.snapshot('p', 's').enabled, true);
assert.equal(queue.snapshot('p', 's').pauseReason, null, 'empty drain is idle, not paused');

// A new enqueue/resume while the previous drain is saving its final snapshot
// must retain the same controller and consume the new work.
compactStatus = 'completed';
entry.workState.queue = [{ id: 'late-compact', kind: 'compact', text: '/compact' }, { id: 'late-prompt', text: 'after idle compression' }];
queue.resume('p', 's');
for (let n = 0; n < 30; n++) await setImmediate();
assert.deepEqual(entry.workState.queue, []);
assert.equal(operations.at(-1), 'after idle compression');
assert.equal(queue.snapshot('p', 's').pauseReason, null);
console.log('PASS: explicit pause survives empty queue; idle compression automatically hands off to prompts');

let finishSave, deferSave = true, raceQueue;
const raceEntry = { sessionId: 'r', workState: { queue: [] } };
const raceRunner = createSessionRunner({ onChange: task => raceQueue?.taskChanged(task) });
raceQueue = createQueueService({
  runner: raceRunner, instances: new Map([['p', item]]),
  conversations: new Map([['p', new Map([['r', raceEntry]])]]),
  lifecycle: { isLocked: () => false }, publish() {},
  saveConversations: () => deferSave ? new Promise(resolve => { finishSave = resolve; }) : Promise.resolve(),
  promptService: { start: (_item, sid, data) => raceRunner.start('p', sid, 'prompt', async () => {
    data.onAccepted(); return { stopReason: 'end_turn' };
  }) },
});
raceQueue.resume('p', 'r');
await setImmediate();
assert.equal(typeof finishSave, 'function');
raceEntry.workState.queue.push({ id: 'during-save', text: 'new message' });
deferSave = false;
raceQueue.resume('p', 'r');
finishSave();
for (let n = 0; n < 20; n++) await setImmediate();
assert.deepEqual(raceEntry.workState.queueConsumed, ['during-save']);
assert.equal(raceQueue.snapshot('p', 'r').enabled, true);
raceQueue.pause('p', 'r');
raceQueue.pause('p', 'r', 'editing');
assert.equal(raceQueue.snapshot('p', 'r').pauseReason, 'user', 'editing cannot replace an existing stop');
console.log('PASS: resume during final persistence retains queue ownership and consumes new work');

// Both manual and automatic compaction get one attempt, then advance.
for (const autoCompact of [true, false]) {
 compactError = false; compactStatus = 'failed';
 const limitedRunner = createSessionRunner();
 const limitedEntry = { sessionId: 's', workState: { queue: [{ id: 'limit', kind: 'compact', text: '/compact', autoCompact }, { id: 'next', text: 'next' }] } };
 let attempts = 0, prompts = 0;
 const limitedQueue = createQueueService({
  runner: limitedRunner, instances: new Map([['p', item]]), conversations: new Map([['p', new Map([['s', limitedEntry]])]]),
  lifecycle: { isLocked: () => false }, saveConversations() {}, publish() {},
  compactService: { run: async () => { attempts++; throw new Error('rate limit'); } },
  promptService: { start: () => ({ promise: Promise.resolve((prompts++, { stopReason: 'end_turn' })) }) },
 });
 limitedQueue.resume('p', 's');
 for (let n = 0; n < 20; n++) await setImmediate();
 assert.equal(attempts, 1);
 assert.equal(prompts, 1);
 assert.equal(limitedEntry.workState.queue.length, 0);
}
console.log('PASS: automatic compaction throttling skips once; manual throttling skips without retries');

// In-flight work is reserved outside the pending queue. Priority work cannot
// reorder it. A failed item is recorded once and subsequent work continues.
{
  let service, finish, rejectCurrent;
  const seen = [];
  const profile = { id: 'reserved', provider: 'kiro' };
  const conversation = { workState: { queue: [{ id: 'running', text: 'current' }] } };
  const execution = createSessionRunner({ onChange: task => service?.taskChanged(task) });
  service = createQueueService({ runner: execution, instances: new Map([[profile.id, profile]]), conversations: new Map([[profile.id, new Map([['s', conversation]])]]), lifecycle: { isLocked: () => false }, saveConversations: async () => {}, publish() {},
    compactService: { run: async () => { seen.push('compact'); return { status: 'completed' }; } },
    promptService: { start: (_item, sid, data) => execution.start(profile.id, sid, 'prompt', async () => {
      seen.push(data.text);
      if (data.text === 'current') await new Promise((resolve, reject) => { finish = resolve; rejectCurrent = reject; });
      data.onAccepted(); return { stopReason: 'end_turn' };
    }) },
  });
  service.resume(profile.id, 's');
  for (let n = 0; n < 10 && !finish; n++) await setImmediate();
  conversation.workState.queue.push({ id: 'later', text: 'later' });
  assert.equal(conversation.workState.queueRunning.id, 'running');
  assert.deepEqual(conversation.workState.queue.map(x => x.id), ['later']);
  const edit = createSessionEditActions({ lifecycle: { isLocked: () => false }, conversations: new Map([[profile.id, new Map([['s', conversation]])]]), saveConversations: async () => {} });
  await edit({ operation: 'work-state', id: profile.id, item: profile, input: { sessionId: 's', value: {
    queueBase: [{ id: 'running', text: 'current' }],
    queue: [{ id: 'priority', kind: 'compact', text: '/compact', autoCompact: true }, { id: 'running', text: 'edited while executing' }, { id: 'later', text: 'later' }],
  } } });
  assert.deepEqual(conversation.workState.queue.map(x => x.id), ['priority', 'later'], 'stale save cannot restore the running item');
  assert.equal(conversation.workState.queueRunning.text, 'current', 'running payload cannot be edited');
  service.resume(profile.id, 's');
  assert.deepEqual(seen, ['current'], 'priority work cannot interrupt current execution');
  finish();
  for (let n = 0; n < 30; n++) await setImmediate();
  assert.deepEqual(seen, ['current', 'compact', 'later']);
  assert.equal(conversation.workState.queueRunning, null);
  conversation.workState.queue = [{ id: 'running', text: 'current' }];
  finish = null;
  service.resume(profile.id, 's');
  for (let n = 0; n < 10 && !finish; n++) await setImmediate();
  conversation.workState.queue.push({ id: 'later', text: 'later' });
  rejectCurrent(new Error('rate limit'));
  for (let n = 0; n < 20; n++) await setImmediate();
  assert.deepEqual(conversation.workState.queue.map(x => x.id), []);
  assert.equal(service.snapshot(profile.id, 's').pauseReason, null);
  assert.deepEqual(seen.slice(-2), ['current', 'later']);
}
console.log('PASS: running reservation is invisible to pending order, priority compaction follows current work, rejected work is not retried');

// Editing a later item allows its predecessors to run; only its own dispatch waits.
{
 const profile = { id: 'edit' }, seen = [];
 const conversation = { workState: { queue: [{id:'a',text:'a'}, {id:'b',text:'b'}, {id:'c',text:'c'}] } };
 const service = createQueueService({ runner: createSessionRunner(), instances: new Map([['edit',profile]]), conversations: new Map([['edit',new Map([['s',conversation]])]]), lifecycle:{isLocked:()=>false}, saveConversations(){},publish(){},
  promptService:{start:(_item,_sid,data)=>({promise:Promise.resolve((seen.push(data.text),{stopReason:'max_tokens'}))})} });
 service.pause('edit','s','editing','b');
 service.resume('edit','s');
 for(let n=0;n<20;n++) await setImmediate();
 assert.deepEqual(seen,['a']);
 assert.equal(conversation.workState.queueRunning,null);
 assert.deepEqual(conversation.workState.queue.map(x=>x.id),['b','c']);
 service.finishEditing('edit','s');
 for(let n=0;n<20;n++) await setImmediate();
 assert.deepEqual(seen,['a','b\nc']);
 conversation.workState.queue=[{id:'d',text:'d'}];
 service.pause('edit','s','editing','d');
 service.pause('edit','s');
 service.finishEditing('edit','s');
 for(let n=0;n<10;n++) await setImmediate();
 assert.deepEqual(seen,['a','b\nc']);
 assert.equal(service.snapshot('edit','s').pauseReason,'user');
}
console.log('PASS: editing waits only at dispatch; terminal stop reasons continue; explicit stop survives edit completion');

// A delayed callback from an old editor cannot release a newer editor.
{
 const profile = { id: 'edit-token' };
 const conversation = { workState: { queue: [{ id: 'a', text: 'a' }] } };
 const service = createQueueService({ runner: createSessionRunner(), instances: new Map([[profile.id, profile]]), conversations: new Map([[profile.id, new Map([['s', conversation]])]]), lifecycle: { isLocked: () => false }, saveConversations() {}, publish() {} });
 service.pause(profile.id, 's', 'editing', 'a', 'old');
 service.pause(profile.id, 's', 'editing', 'a', 'new');
 service.finishEditing(profile.id, 's', 'old');
 assert.equal(service.snapshot(profile.id, 's').pauseReason, 'editing');
 service.pause(profile.id, 's');
 service.finishEditing(profile.id, 's', 'new');
 assert.equal(service.snapshot(profile.id, 's').pauseReason, 'user');
}
{
 const conversation = { workState: { queue: [{ id: 'a', text: 'a' }] } };
 const service = createQueueService({ editLeaseMs: 80, runner: createSessionRunner(), instances: new Map(), conversations: new Map([['lease', new Map([['s', conversation]])]]), lifecycle: { isLocked: () => false }, saveConversations() {}, publish() {} });
 const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
 const editing = () => service.snapshot('lease', 's').pauseReason === 'editing';
 let released = 0;
 service.pause('lease', 's', 'editing', 'a', 'gone');
 assert.equal(editing(), true);
 for (let n = 0; n < 6; n++) { await wait(25); service.renewEditing('lease', 's', 'a', 'gone'); if (!editing()) released++; }
 assert.equal(released, 0, 'renewals keep the lock');
 service.renewEditing('lease', 's', 'a', 'other');
 await wait(200);
 assert.equal(editing(), false, 'an abandoned edit lapses');
 service.renewEditing('lease', 's', 'a', 'gone');
 assert.equal(editing(), true, 'an open editor takes a lost lock again');
 service.finishEditing('lease', 's', 'gone');
 assert.equal(editing(), false);
}
console.log('PASS: an edit lock lapses when its page is gone');
console.log('PASS: stale edit completion cannot release a newer editor or override a user stop');

// Only a successful reply completion checks passive context usage. It inserts
// ahead of pending work, even with no browser or no existing queue consumer.
for (const queued of [false, true]) {
 let service, finish, directReply;
 const seen = [], profile = { id: 'auto-reply', provider: 'kiro' };
 const conversation = { sessionId: 's', workState: { autoCompact: true, threshold: 99, queue: queued ? [{ id:'reply',text:'reply' }] : [] }, events: [ { update: { sessionUpdate:'usage_update',used:90,size:100 } } ] };
 const execution = createSessionRunner({onChange: task => service?.taskChanged(task)});
 service = createQueueService({runner:execution,instances:new Map([[profile.id,profile]]), conversations:new Map([[profile.id,new Map([['s',conversation]])]]),lifecycle:{isLocked:()=>false},saveConversations(){},publish(){},
  initializations:new Map([[profile.id,{agentCapabilities:{_meta:{fox:{extensionMethods:['compact']}}}}]]),operation:()=> 'compact',
  compactService:{run:()=>execution.start(profile.id,'s','compact',async()=>{seen.push('compact');throw new Error('compact failed');}).promise},
  promptService:{start:(_item,sid,data)=>execution.start(profile.id,sid,'prompt',async()=>{
   seen.push(data.text);
   if(data.text==='reply') await new Promise(resolve=>{finish=resolve;});
   data.onAccepted(); return {stopReason:'end_turn'};
  })}
 });
 if(queued) service.resume(profile.id,'s');
 else directReply = execution.start(profile.id,'s','prompt',async()=>{seen.push('reply');await new Promise(resolve=>{finish=resolve;});return {stopReason:'end_turn'};});
 for(let n=0;n<10&&!finish;n++) await setImmediate();
 if (queued) conversation.workState.queue.push({id:'next',text:'next'});
 assert.deepEqual(seen,['reply'],'no compaction while reply is running');
 assert.equal(conversation.workState.queue.some(x=>x.autoCompact),false);
 finish();
 if (directReply) await directReply.promise; // Surface failures in the terminal handoff itself.
 for(let n=0;n<40;n++) await setImmediate();
 assert.deepEqual(seen,queued?['reply','compact','next','compact']:['reply','compact']);
 assert.notEqual(conversation.workState.compactionBlocked,true,'failed compaction does not lock subsequent eligible replies');
 assert.equal(conversation.workState.queue.length,0);
 service.taskChanged({profileId:profile.id,sessionId:'s',kind:'compact',status:'succeeded',result:{status:'completed'}});
 for(let n=0;n<5;n++) await setImmediate();
 assert.equal(seen.filter(x=>x==='compact').length,queued?2:1,'each eligible reply may compress once; compaction completion cannot trigger another');
}
console.log('PASS: passive context checked after reply only; automatic compaction precedes pending work, retries only after a new reply and runs without a browser');

for (const scenario of ['cli-limit','below','missing','invalidated','blocked','stopped','cancelled','failed','disabled','duplicate','native-compacted']) {
 const profile={id:'guard',provider:'kiro'};
 const conversation={events:scenario==='missing'?[]:[{update:{sessionUpdate:'usage_update',used:scenario==='below'?50:90,size:100}}],workState:{autoCompact:scenario!=='disabled',threshold:80,compactionBlocked:scenario==='blocked',queue:[]}};
 if(scenario==='invalidated') conversation.events.push({update:{sessionUpdate:'session_info_update',_meta:{fox:{contextUsageInvalidated:true}}}});
 let attempts=0;
 const service=createQueueService({cliThreshold:provider=>provider==='kiro'&&scenario==='cli-limit'?95:80,runner:createSessionRunner(),instances:new Map([[profile.id,profile]]),conversations:new Map([[profile.id,new Map([['s',conversation]])]]),lifecycle:{isLocked:()=>false},saveConversations(){},publish(){},initializations:new Map([[profile.id,{agentCapabilities:{_meta:{fox:{extensionMethods:['compact']}}}}]]),operation:()=> 'compact', compactService:{run:async()=>{attempts++;return {status:'completed'};}}});
 if(scenario==='stopped') service.pause(profile.id,'s');
 const task={profileId:profile.id,sessionId:'s',taskId:'reply',kind:'prompt',status:scenario==='failed'?'failed':scenario==='cancelled'?'cancelled':'succeeded',result:{stopReason:'end_turn',compacted:scenario==='native-compacted'}};
 service.taskChanged(task);
 if(scenario==='duplicate') service.taskChanged(task);
 for(let n=0;n<20;n++) await setImmediate();
 assert.equal(attempts,['blocked','duplicate'].includes(scenario)?1:0,scenario);
}
console.log('PASS: reply auto-compaction respects usage and terminal status, ignores legacy locks, honors user stops, and deduplicates completion');

// Missing and explicitly invalidated usage defer the same reply's decision;
// neither may reuse an older high snapshot or lose the later usage update.
for (const invalidated of [false, true]) {
 const profile = { id: 'late-usage', provider: 'kiro' };
 const conversation = { workState: { autoCompact: true, threshold: 80, queue: [] }, events: invalidated ? [
  { update: { sessionUpdate: 'usage_update', used: 90, size: 100 } },
  { update: { sessionUpdate: 'session_info_update', _meta: { fox: { contextUsageInvalidated: true } } } }
 ] : [] };
 let attempts = 0;
 const service = createQueueService({ runner: createSessionRunner(), instances: new Map([[profile.id, profile]]), conversations: new Map([[profile.id, new Map([['s', conversation]])]]), lifecycle: { isLocked: () => false }, saveConversations() {}, publish() {},
  initializations: new Map([[profile.id, { agentCapabilities: { _meta: { fox: { extensionMethods: ['compact'] } } } }]]), operation: () => 'compact',
  compactService: { run: async () => { attempts++; return { status: 'completed' }; } }
 });
 const task = { profileId: profile.id, sessionId: 's', taskId: 'reply', kind: 'prompt', status: 'succeeded', result: { stopReason: 'end_turn' } };
 service.taskChanged(task);
 for (let n = 0; n < 10; n++) await setImmediate();
 assert.equal(attempts, 0, 'missing usage must wait rather than reuse stale context');
 conversation.events.push({ update: { sessionUpdate: 'usage_update', used: 90, size: 100 } });
 service.contextChanged(profile.id, 's');
 service.contextChanged(profile.id, 's');
 for (let n = 0; n < 20; n++) await setImmediate();
 assert.equal(attempts, 1, 'later usage resumes the pending decision exactly once');
 service.taskChanged(task);
 for (let n = 0; n < 10; n++) await setImmediate();
 assert.equal(attempts, 1, 'duplicate completion cannot repeat delayed compaction');
}
console.log('PASS: missing and invalidated usage wait for a fresh snapshot and resume exactly once');

// The header run/stop intent is independent of empty queues, reply results,
// editing and stale automatic wakeups. It survives controller recreation.
{
  const profile = { id: 'continuous' }, seen = [];
  const entry = { workState: { queue: [] } };
  const dependencies = {
    compactService: { run: async () => ({ status: "completed" }) },
    runner: createSessionRunner(), instances: new Map([[profile.id, profile]]),
    conversations: new Map([[profile.id, new Map([['s', entry]])]]),
    lifecycle: { isLocked: () => false }, saveConversations() {}, publish() {},
    promptService: { start: (_item, _sid, data) => ({ promise: Promise.resolve().then(() => {
      seen.push(data.text); data.onAccepted();
      if (data.text === 'fail') throw new Error('rejected');
      return { stopReason: data.text === 'cancel' ? 'cancelled' : 'max_tokens' };
    }) }) },
  };
  let service = createQueueService(dependencies);
  assert.equal(service.snapshot(profile.id, 's').enabled, true);
  entry.workState.queue = [{id:'a',text:'a'}];
  service.workChanged(profile.id, 's');
  for(let n=0;n<15;n++) await setImmediate();
  assert.deepEqual(seen,['a']);
  assert.equal(service.snapshot(profile.id, 's').enabled,true,'empty queue keeps run intent');
  entry.workState.queue = ['cancel','fail','after'].flatMap(text => [{id:text,text}, {id:'barrier-'+text, text:'/compact'}]);
  service.workChanged(profile.id,'s');
  for(let n=0;n<20;n++) await setImmediate();
  assert.deepEqual(seen,['a','cancel','fail','after'],'terminal results do not stop subsequent work');
  assert.equal(service.getTask(profile.id, 's', 'fail').status, 'failed');
  assert.equal(service.getTask(profile.id, 's', 'a').status, 'stopped');
  service.pause(profile.id,'s');
  await service.saveControl(profile.id,'s');
  entry.workState.queue=[{id:'held',text:'held'}];
  service.workChanged(profile.id,'s');
  service.pause(profile.id,'s','editing','held','edit');
  service.finishEditing(profile.id,'s','edit');
  for(let n=0;n<10;n++) await setImmediate();
  assert.equal(seen.at(-1),'after','saving or editing cannot override stop');
  service = createQueueService(dependencies);
  assert.equal(service.snapshot(profile.id,'s').enabled,false,'persisted stop survives recreation');
  service.workChanged(profile.id,'s');
  for(let n=0;n<5;n++) await setImmediate();
  assert.equal(seen.at(-1),'after');
  service.resume(profile.id,'s');
  for(let n=0;n<15;n++) await setImmediate();
  assert.equal(seen.at(-1),'held');
  assert.equal(service.snapshot(profile.id,'s').enabled,true);
}
console.log('PASS: continuous run across empty queues and terminal results; explicit stop survives edits, saves, wakeups and recreation');

{
  const interrupted = { id: 'interrupted', text: 'do not replay after restart' };
  const queueSteering = { id: 'a', batchIds: ['a', 'b'], text: 'a\nb' };
  const restored = { workState: { queueRunning: interrupted, queueSteering, queue: [interrupted, { id: 'b', text: 'b' }], queueEnabled: false } };
  const service = createQueueService({
    runner, instances: new Map([['p', item]]), conversations: new Map([['p', new Map([['s', restored]])]]),
    lifecycle: { isLocked: () => false }, saveConversations() {},
  });
  assert.equal(service.getTask('p', 's', interrupted.id).status, 'running');
  await service.start();
  assert.equal(service.getTask('p', 's', interrupted.id).status, 'unconfirmed');
  assert.equal(service.getTask('p', 'another', interrupted.id), null);
  assert.deepEqual(restored.workState.queue, []);
  assert.deepEqual(restored.workState.queueConsumed, [interrupted.id, 'a', 'b']);
  assert.equal(service.getTask('p', 's', 'b').status, 'unconfirmed');
  assert.equal(service.list('p')[0].result.status, 'unconfirmed');
}

// The active prompt may itself be queue-owned. A wake during steering must
// neither duplicate delivery nor allow compression to overtake the batch.
for (const outcome of ['accepted', 'unsupported', 'rejected', 'unknown', 'late-rejection']) {
  const seen = [], profile = { id: 'batch' };
  const entry = { workState: { queue: [{ id: 'start', text: 'start' }] } };
  let service, finish, settle;
  const execution = createSessionRunner({ onChange: task => service.taskChanged(task) });
  service = createQueueService({
    runner: execution, instances: new Map([[profile.id, profile]]),
    conversations: new Map([[profile.id, new Map([['target', entry]])]]),
    lifecycle: { isLocked: () => false }, saveConversations() {}, publish() {},
    operation: (_, name) => name === 'steer' && outcome !== 'unsupported',
    steer: async (_, data) => {
      assert.equal(data.sessionId, 'target');
      seen.push('steer:' + data.text);
      await new Promise(resolve => { settle = resolve; });
      if (outcome === 'unknown') throw new Error('connection closed');
      return ['rejected', 'late-rejection'].includes(outcome) ? { status: 409, value: { code: 'steer_rejected' } } : { status: 200, value: {} };
    },
    compactService: { run: async () => { seen.push('compact'); return { status: 'completed' }; } },
    promptService: { start: (_, sid, data) => execution.start(profile.id, sid, 'prompt', async () => {
      seen.push(data.text);
      if (data.text === 'start') await new Promise(resolve => { finish = resolve; });
      data.onAccepted();
      return { stopReason: 'end_turn' };
    }) },
  });
  const wake = () => service.workChanged(profile.id, 'target');
  wake();
  await setImmediate();
  entry.workState.queue = ['a', 'b', '/compact', 'c', 'd'].map(text => ({ id: text, text }));
  wake(); wake();
  await setImmediate();
  const before = outcome === 'unsupported' ? ['start'] : ['start', 'steer:a\nb'];
  assert.deepEqual(seen, before);
  if (settle) {
    assert.equal(service.getTask(profile.id, 'target', 'b').status, 'running');
    if (outcome === 'late-rejection') {
      finish();
      await setImmediate();
      entry.workState.queue.unshift({ id: 'auto', kind: 'compact', text: '压缩', autoCompact: true });
      settle();
      await setImmediate();
      assert.deepEqual(seen, [...before, 'compact', 'a\nb', 'compact', 'c\nd']);
      continue;
    }
    settle();
    await setImmediate();
    wake();
    await setImmediate();
    assert.deepEqual(seen, before);
  }
  finish();
  await setImmediate();
  const fallback = ['unsupported', 'rejected'].includes(outcome) ? ['a\nb'] : [];
  assert.deepEqual(seen, [...before, ...fallback, 'compact', 'c\nd']);
  for (const id of ['a', 'b', 'c', 'd']) {
    assert.equal(entry.workState.queueConsumed.filter(value => value === id).length, 1);
    assert.equal(service.getTask(profile.id, 'target', id).status,
      outcome === 'unknown' && ['a', 'b'].includes(id) ? 'unconfirmed' : 'succeeded');
  }
}
console.log('PASS: steering and fallback batch by compression, preserve target and avoid duplicate sends');

// A provider that is not ready to take input right after a turn starts rejects once;
// the message must be steered shortly after instead of waiting for the whole turn.
{
  const seen = [], profile = { id: 'transient' };
  const entry = { workState: { queue: [{ id: 'start', text: 'start' }] } };
  let service, finish, attempts = 0;
  const execution = createSessionRunner({ onChange: task => service.taskChanged(task) });
  service = createQueueService({
    runner: execution, instances: new Map([[profile.id, profile]]),
    conversations: new Map([[profile.id, new Map([['target', entry]])]]),
    lifecycle: { isLocked: () => false }, saveConversations() {}, publish() {},
    operation: (_, name) => name === 'steer',
    steer: async (_, data) => {
      seen.push('steer:' + data.text);
      return ++attempts === 1 ? { status: 409, value: { retryable: true, code: 'steer_rejected' } } : { status: 200, value: {} };
    },
    compactService: { run: async () => ({ status: 'completed' }) },
    promptService: { start: (_, sid, data) => execution.start(profile.id, sid, 'prompt', async () => {
      seen.push(data.text);
      if (data.text === 'start') await new Promise(resolve => { finish = resolve; });
      data.onAccepted();
      return { stopReason: 'end_turn' };
    }) },
  });
  service.workChanged(profile.id, 'target');
  await setImmediate();
  entry.workState.queue = [{ id: 'a', text: 'a' }];
  service.workChanged(profile.id, 'target');
  await setImmediate();
  assert.deepEqual(seen, ['start', 'steer:a'], 'first attempt happens at once');
  service.workChanged(profile.id, 'target');
  await setImmediate();
  assert.deepEqual(seen, ['start', 'steer:a'], 'no tight retry loop');
  // Timers may fire a moment before the wall clock reaches the deadline; the retry must still happen.
  const now = Date.now, frozen = now();
  Date.now = () => frozen;
  try { await new Promise(resolve => setTimeout(resolve, 900)); } finally { Date.now = now; }
  assert.deepEqual(seen, ['start', 'steer:a', 'steer:a'], 'retried during the same turn');
  assert.deepEqual(entry.workState.queue, []);
  finish();
  await setImmediate();
  assert.deepEqual(seen, ['start', 'steer:a', 'steer:a'], 'steered message is not sent again');
  console.log('PASS: a transient steering rejection is retried within the turn without duplicate delivery');
}
