import { firstHandoffCheckpoint, handoffHistory, handoffPromptBlocks } from "../server/application/sessions/handoff.mjs";
import { requestMountRefresh } from '../server/domain/session-mounts.mjs';
import { referencePathExists } from '../server/infrastructure/files/paths.mjs';
import { createTransferReferenceResolver } from '../server/application/sessions/transfer-references.mjs';
const transferReferences = createTransferReferenceResolver(referencePathExists);
import { promptBlocks } from '../server/infrastructure/files/attachments.mjs';
import assert from 'node:assert/strict';
import { buildTransferContext } from '../server/application/sessions/transfer-context.mjs';
const event = (role, text) => ({ update: { sessionUpdate: role === 'user' ? 'user_message_chunk' : 'agent_message_chunk', content: { type: 'text', text }, replace: true } });
const compact = summary => ({ update: { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'summarization_completed', conversationSummary: summary } } } });
const huge = '开头的重要任务\n' + '中😀文\\\"\n'.repeat(20000) + '\n末尾的重要结论';
const entry = { events: [event('user', 'obsolete'), compact('old summary'), event('user', 'old tail'), compact(huge), event('user', huge), event('assistant', 'newest answer'), { update: {sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'secret reasoning'}} }, { update: {sessionUpdate:'tool_call',rawOutput:'secret tool output'} }] };
const original = JSON.stringify(entry);
const plan = buildTransferContext(entry);
assert.ok(Buffer.byteLength(plan.context) <= 24000);
const rows = plan.context.split('\n').map(row => JSON.parse(row));
assert.ok(rows.some(row => row.role === 'summary' && row.text.includes('开头的重要任务') && row.text.includes('末尾的重要结论')));
assert.equal(rows.some(row => row.role === 'user'),false,'oversized natural turn must be omitted whole');
assert.doesNotMatch(plan.context,/newest answer/,'never keep an orphan answer from the omitted turn');
assert.match(plan.context, /省略/);
assert.doesNotMatch(plan.context, /old summary|obsolete|old tail|secret reasoning|secret tool output/);
assert.equal(plan.info.truncated, true);
assert.equal(JSON.stringify(entry), original, 'budgeting must not truncate archived history');
assert.equal(plan.seed.summary, huge, 'preserve the full compact separately from the injection budget');
for (const bytes of [1024, 3000, 8000, 24000]) {
 const limited = buildTransferContext(entry, {maxBytes:bytes});
 assert.ok(Buffer.byteLength(limited.context) <= bytes);
 for(const row of limited.context.split('\n')) assert.doesNotThrow(()=>JSON.parse(row));
}
// Compact checkpoints and restored seeds must retain each known speaker.
{
  const events = [compact('shared summary'), event('user', 'question'),
    { ...event('assistant', 'first'), historyOrigin: 'a:1', historyProvider: 'codex' },
    { ...event('assistant', 'second'), historyOrigin: 'b:2', historyProvider: 'kiro' }];
  const expected = [
    { role: 'user', text: 'question' },
    { role: 'assistant', text: 'first', provider: 'codex' },
    { role: 'assistant', text: 'second', provider: 'kiro' },
  ];
  let transferSeed;
  for (let hop = 0; hop < 3; hop++) {
    const result = buildTransferContext({ events, transferSeed });
    transferSeed = JSON.parse(JSON.stringify(result.seed));
    assert.deepEqual(transferSeed.messages, expected);
    const rows = result.context.split('\n').map(line => JSON.parse(line));
    assert.deepEqual(rows.filter(row => ['user', 'assistant'].includes(row.role)), expected);
    assert.deepEqual(rows.find(row => row.role === 'summary'), { role: 'summary', text: 'shared summary' });
  }
}

// Every hop replaces the seed, rather than nesting previous JSONL injections.
let current = { ...entry, transferSeed: plan.seed, events:[...entry.events,event('user','work done on B'),event('assistant','B result')] };
let next = buildTransferContext(current);
assert.match(next.context,/work done on B/);
assert.match(next.context,/B result/);
assert.equal(next.seed.summary,huge);
assert.equal(next.context.match(/context_notice/g).length,1);
assert.doesNotMatch(next.context,/obsolete|old summary/);
current = {...current, transferSeed:next.seed, events:[...current.events,compact('new compact on B'),event('user','return to A')]};
next=buildTransferContext(current);
assert.match(next.context,/new compact on B|return to A/);
assert.doesNotMatch(next.context,/开头的重要任务|B result/);
assert.equal(next.context.match(/context_notice/g).length,1);
console.log('PASS: latest compact, oversized summary and messages, UTF-8/JSON budget, full history preservation, bounded round-trip seed and newer compact replacement');

// Historical attachment tokens are inert text, not fresh uploads or path reads.
const {createPromptService}=await import('../server/application/tasks/prompt.mjs');
const historical=Array.from({length:30},(_,i)=>`⟦old-image-${i}.png⟧`).join(' ');
const promptEntry={sessionId:'s',cwd:'/work',events:[],continuation:historical,continuationVersion:3,transferSeed:{messages:[{role:'user',text:historical}],eventIndex:0},files:Object.fromEntries(Array.from({length:30},(_,i)=>[`⟦old-image-${i}.png⟧`,{path:'/missing/image.png',name:`old-image-${i}.png`}]))};
let outgoing;
const service=createPromptService({ transferReferences,
  promptBlocks,
 runner:{start:(id,sid,kind,run)=>({promise:run()})}, conversations:new Map([['p',new Map([['s',promptEntry]])]]),
 lifecycle:{isLocked:()=>false},initializations:new Map(),reconnectSession:async()=>{},saveConversations:()=>{},cancellingPrompts:new Set(),publish:()=>{},
 rpc:async(id,method,params)=>{outgoing=params.prompt;return {stopReason:'end_turn'};},
});
await service.start({id:'p',provider:'kiro'},'s',{text:'continue'}).promise;
assert.equal(outgoing.length,2);assert.match(outgoing[0].text,/old-image-29/);assert.equal(outgoing[1].text,'continue');assert.equal(promptEntry.continuation,undefined);
console.log('PASS: transferred historical attachment references remain inert and cannot bypass the bounded context or re-upload missing files');

const {preparePendingTransfer}=await import('../server/application/sessions/transfer-context.mjs');
const legacy={events:[],continuationVersion:1,continuation:'old',transferSeed:{summary:huge,messages:[{role:'user',text:'legacy recent'}],eventIndex:0}};
preparePendingTransfer(legacy);
assert.equal(legacy.continuationVersion,3);assert.ok(Buffer.byteLength(legacy.continuation)<=24000);assert.match(legacy.continuation,/legacy recent/);assert.equal(legacy.transferSeed.summary,huge);
console.log('PASS: pending legacy transfer upgrades retain the full summary while enforcing the same byte budget');

const {previewMessages}=await import('../shared/policies/history-preview.js');
const collision=[
 {historyOrigin:'A:s1',update:{sessionUpdate:'agent_message_chunk',messageId:'m1',content:{type:'text',text:'old A'}}},
 {historyOrigin:'B:s2',update:{sessionUpdate:'agent_message_chunk',messageId:'m1',content:{type:'text',text:'old B'}}},
 {update:{sessionUpdate:'agent_message_chunk',messageId:'m1',content:{type:'text',text:'new A'}}},
];
assert.deepEqual(previewMessages(collision).map(message=>message.text),['old A','old B','new A']);
const completion = { historyOrigin: 'B:s2', update: { sessionUpdate: 'session_info_update', _meta: { fox: { kind: 'turn_completion' } } } };
assert.deepEqual(previewMessages([...collision, completion]).map(message => Boolean(message.final)), [false, true, false]);
console.log('PASS: repeated CLI message IDs remain separate across migration origins');

// UI markers stay in archived history but cannot become portable dialogue,
// including when restored from older migration seeds.
const marked = {
 transferSeed: { eventIndex: 0, messages: [
  {role:'user',text:'seed question'},
  {role:'status',text:'上下文已压缩'},
  {role:'system',text:'internal system marker'},
  {role:'tool',text:'internal tool marker'},
  {role:'thought',text:'internal thought marker'},
  {role:'assistant',text:'seed answer'},
 ] },
 events: [event('user','current question'),
  ...['completed','cancelled','failed','unconfirmed'].map(status=>({update:{sessionUpdate:'fox_compaction',status,error:'internal compact error'}})),
  event('assistant','current answer'), event('user','请解释“上下文已压缩”是什么意思')],
};
const markedOriginal = JSON.stringify(marked);
const portable = buildTransferContext(marked);
const portableRows = portable.context.split('\n').map(JSON.parse);
assert.deepEqual(portableRows.filter(row=>row.role!=='context_notice'),[
 {role:'user',text:'seed question'}, {role:'assistant',text:'seed answer'},
 {role:'user',text:'current question'}, {role:'assistant',text:'current answer'},
 {role:'user',text:'请解释“上下文已压缩”是什么意思'},
]);
assert.doesNotMatch(portable.context,/internal .* marker|internal compact error|压缩已取消|压缩结果未确认|上下文已压缩（待确认）/);
assert.ok(portable.seed.messages.every(row=>['user','assistant'].includes(row.role)));
assert.equal(JSON.stringify(marked),markedOriginal);
const roundTrip = buildTransferContext({events:[],transferSeed:{...portable.seed,eventIndex:0}});
assert.deepEqual(roundTrip.seed.messages,portable.seed.messages);
console.log('PASS: migration excludes typed UI/system markers from history and seeds, preserves literal dialogue and archived markers across hops');

const {TRANSFER_PROTOCOL_VERSION, TRANSFER_CONTEXT_MAX_BYTES, transferHistoryBlocks} = await import('../shared/contracts/session-transfer.js');
assert.equal(portable.info.version,TRANSFER_PROTOCOL_VERSION);
assert.equal(portable.info.maxBytes,TRANSFER_CONTEXT_MAX_BYTES);
assert.deepEqual(transferHistoryBlocks({}),[]);
const historyBlocks=transferHistoryBlocks({continuation:portable.context,cwd:'/new',transferredFrom:{cwd:'/old'}});
assert.equal(historyBlocks.length,1);
assert.equal(historyBlocks[0].type,'text');
assert.ok(historyBlocks[0].text.endsWith('<history>\n'+portable.context+'\n</history>'));
assert.match(historyBlocks[0].text,/当前目录 \/new，来源会话目录 \/old/);
console.log('PASS: shared transfer contract version, budget and historical prompt envelope');

const emptyPlan = buildTransferContext({ events: [] });
const emptyEntry = {
  sessionId: 'empty', cwd: '/work', events: [], continuation: emptyPlan.context,
  continuationVersion: TRANSFER_PROTOCOL_VERSION, transferSeed: emptyPlan.seed,
  trustAllTools: true,
  workState: { mounts: { selectedTools: ['local-test'] } },
};
let stopReason = 'cancelled';
let launchChecks = 0;
let contractRevision = 'original';
let channelAvailable = true;
const emptyService = createPromptService({
  transferReferences, promptBlocks,
  runner: { start: (_id, _sid, _kind, run) => ({ promise: run() }) },
  conversations: new Map([['p', new Map([['empty', emptyEntry]])]]),
  lifecycle: { isLocked: () => false }, initializations: new Map(), saveConversations() {},
  cancellingPrompts: new Set(), publish() {},
  mountContexts: new Map([['channel-bridge', {
    signature: context => context?.channelId || '',
    describe: () => channelAvailable ? '频道入口' : null,
  }]]),
  listTools: ids => {
    assert.deepEqual(ids, ['local-test']);
    return [{ id: 'local-test', displayName: '本机工具', exists: true, path: '/tool/path', contractPath: '/docs/SKILL.md', description: '查本机环境。' + '详细说明'.repeat(10) + '超出索引范围', contractRevision }];
  },
  durableLaunch: {
    async forPrompt(_profile, _entry, tools, options) {
      assert.equal(typeof options.connection, 'boolean');
      assert(tools.has('local-test'));
      launchChecks++;
      return { text: options.connection ? undefined : 'Fox inline launcher', dispose() {} };
    },
  },
  rpc: async (_id, _method, params) => {
    outgoing = params.prompt;
    return { stopReason };
  },
});
await emptyService.start({ id: 'p', provider: 'claude' }, 'empty', { text: 'hi' }).promise;
assert.equal(outgoing.length, 2);
assert.match(outgoing[0].text, /<session_capabilities>[\s\S]*本机工具/);
assert.doesNotMatch(outgoing[0].text, /toolId:/, 'Claude uses its own background tasks');
assert.match(outgoing[0].text, /\/docs\/SKILL\.md.*查本机环境/);
assert.doesNotMatch(outgoing[0].text, /\/tool\/path|超出索引范围/);
assert.equal(outgoing[1].text, 'hi');
assert.equal(emptyEntry.workState.mounts.injectedTools, undefined);
assert(emptyEntry.continuation);
console.log('PASS: empty migration metadata stays out of prompts, mounts stay separate from user text and cancellation retains pending context');

stopReason = 'end_turn';
await emptyService.start({ id: 'p', provider: 'claude' }, 'empty', { text: 'continue transfer' }).promise;
assert.deepEqual(emptyEntry.workState.mounts.injectedTools, ['local-test']);
assert.equal(emptyEntry.continuation, undefined);
await emptyService.start({ id: 'p', provider: 'claude' }, 'empty', { text: 'which workspace?' }).promise;
assert.deepEqual(outgoing.map(block => block.text), ['which workspace?'], 'an unchanged tool index is not repeated');
assert.equal(launchChecks, 0, 'Claude turns never open a Fox launcher');
contractRevision = 'changed';
await emptyService.start({ id: 'p', provider: 'claude' }, 'empty', { text: 'after contract edit' }).promise;
assert.match(outgoing[0].text, /已挂载工具/, 'changes to the contract resend the index even when the tool description is unchanged');
requestMountRefresh(emptyEntry);
emptyEntry.workState.mounts = JSON.parse(JSON.stringify(emptyEntry.workState.mounts));
stopReason = 'cancelled';
await emptyService.start({ id: 'p', provider: 'claude' }, 'empty', { text: 'cancel after compaction' }).promise;
assert.equal(emptyEntry.workState.mounts.pendingRefresh.tools, true);
stopReason = 'end_turn';
await emptyService.start({ id: 'p', provider: 'claude' }, 'empty', { text: 'after compaction' }).promise;
assert.match(outgoing[0].text, /已挂载工具[\s\S]*本机工具/);
assert.match(outgoing[0].text, /SKILL\.md/);
assert.doesNotMatch(outgoing[0].text, /超出索引范围/);
await emptyService.start({ id: 'p', provider: 'claude' }, 'empty', { text: 'next turn' }).promise;
assert.deepEqual(outgoing.map(block => block.text), ['next turn']);
requestMountRefresh(emptyEntry);
emptyEntry.workState.mounts.selectedTools = [];
await emptyService.start({ id: 'p', provider: 'claude' }, 'empty', { text: 'disable tool' }).promise;
assert.match(outgoing[0].text, /已取消挂载：本机工具/);
assert.doesNotMatch(outgoing[0].text, /\/tool\/path/);
assert.deepEqual(emptyEntry.workState.mounts.injectedTools, []);

emptyEntry.workState.mounts.selectedTools = ['local-test'];
emptyEntry.workState.mounts.contexts = { 'channel-bridge': { channelId: 'test-channel' } };
await emptyService.start({ id: 'p', provider: 'claude' }, 'empty', { text: 'mount both' }).promise;
emptyEntry.workState.mounts.refreshAfterCompaction = true;
channelAvailable = false;
await emptyService.start({ id: 'p', provider: 'claude' }, 'empty', { text: 'restore tools only' }).promise;
assert.match(outgoing[0].text, /已挂载工具/);
assert.deepEqual(emptyEntry.workState.mounts.pendingRefresh, { tools: false, contexts: ['channel-bridge'] });
await emptyService.start({ id: 'p', provider: 'claude' }, 'empty', { text: 'channel still unavailable' }).promise;
assert.deepEqual(outgoing.map(block => block.text), ['channel still unavailable']);
channelAvailable = true;
await emptyService.start({ id: 'p', provider: 'claude' }, 'empty', { text: 'channel recovered' }).promise;
assert.match(outgoing[0].text, /频道入口/);
assert.doesNotMatch(outgoing[0].text, /已挂载工具/);
assert.equal(emptyEntry.workState.mounts.pendingRefresh, undefined);

emptyEntry.session = { foxBackgroundTool: true };
await emptyService.start({ id: 'p', provider: 'codex' }, 'empty', { text: '放后台渲染' }).promise;
assert.ok(outgoing.every(block => !block.text.includes('[Fox 后台任务]')));
assert.match(outgoing[0].text, /ASR transcription.*start_background_task.*quick checks/);
await emptyService.start({ id: 'p', provider: 'codex' }, 'empty', { text: '查看 asr.py --help' }).promise;
assert.deepEqual(outgoing.map(block => block.text), ['查看 asr.py --help']);
for (const provider of ['claude', 'kiro', 'antigravity', 'deepseek', 'codex']) {
  emptyEntry.session = { foxBackgroundTool: provider === 'codex' };
  await emptyService.start({ id: 'p', provider }, 'empty', { text: '检查文案【后台执行：渲染【第一集】】再【后台执行：打包】', queued: true }).promise;
  const pattern = provider === 'claude' ? /run_in_background: true/ : ['kiro', 'antigravity'].includes(provider) ? /启动命令/ : /start_background_task/;
  assert.match(outgoing.at(-2).text, pattern);
  assert.equal(outgoing.some(block => block.text === 'Fox inline launcher'), ['kiro', 'antigravity'].includes(provider));
}
assert.throws(() => emptyService.start({ id: 'p', provider: 'codex' }, 'empty', { text: '【后台执行：打包】普通请求【后台执行： 】' }), /块内/);
assert.throws(() => emptyService.start({ id: 'p', provider: 'codex' }, 'empty', { text: '【后台执行：未闭合' }), /右括号/);
assert.match(outgoing.at(-2).text, /调用 fox-background MCP 的 start_background_task/);
assert.equal(outgoing.at(-1).text, '检查文案【后台执行：渲染【第一集】】再【后台执行：打包】');
emptyEntry.workState.mounts.selectedTools = [];
await emptyService.start({ id: 'p', provider: 'codex' }, 'empty', { text: '【后台执行：后台运行渲染脚本】' }).promise;
assert.match(outgoing.at(-2).text, /没有可用的 Fox 托管任务入口/);
await emptyService.start({ id: 'p', provider: 'codex' }, 'empty', { text: '看看渲染进度' }).promise;
assert.deepEqual(outgoing.map(block => block.text), ['看看渲染进度']);

const oversizedHandoff = buildTransferContext({ events: [
  { update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '继续迁移，先验证渲染，禁止发布。' } } },
  { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已移植渲染脚本。' + '长日志'.repeat(5000) + '尚未验证抽帧。' } } },
] }, { handoff: true, maxBytes: 10000 });
assert.match(oversizedHandoff.context, /禁止发布/);
assert.match(oversizedHandoff.context, /尚未验证抽帧/);
assert(oversizedHandoff.info.bytes <= 10000);
assert(oversizedHandoff.info.truncated);

// A new peer gets the compacted prefix once, without replacing the visible history.
{
  const source = { events: [event('user', 'old question'), event('assistant', 'obsolete'),
    compact('early decision'), event('user', 'latest question'), event('assistant', 'latest answer')] };
  const target = { sessionId: 'peer', events: [] };
  target.events = handoffHistory(source.events, target, 'a:1', 'codex').incoming;
  target.handoffPending = target.events[0].handoffId;
  target.handoffCheckpoint = firstHandoffCheckpoint(source);
  const restored = { events: source.events.map(packet => packet.update.sessionUpdate === 'session_info_update' ? { update: {} } : packet),
    transferSeed: buildTransferContext(source).seed };
  assert.deepEqual(firstHandoffCheckpoint(restored), target.handoffCheckpoint);
  delete restored.transferSeed.summaryEventIndex;
  assert.equal(firstHandoffCheckpoint(restored), undefined);
  const prompt = async () => (await handoffPromptBlocks(structuredClone(target), transferReferences))[0].text;
  const initial = await prompt();
  assert.match(initial, /early decision.*latest question.*latest answer/s);
  assert.doesNotMatch(initial, /old question|obsolete/);
  assert.equal(target.events.length, 4);
  assert.deepEqual(firstHandoffCheckpoint(target), target.handoffCheckpoint);
  target.handoffCheckpoint.summary = 'early decision\n' + '长'.repeat(10000);
  const limited = await prompt();
  assert.match(limited, /early decision.*latest answer/s);
  assert.ok(Buffer.byteLength(limited.split('<history>\n')[1].split('\n<\/history>')[0]) <= 10000);
  target.handoffCheckpoint.summary = '长'.repeat(10000);
  assert.match(await prompt(), /obsolete.*latest answer/s);
  target.handoffCheckpoint.summary = 'early decision';
  target.handoffPending = target.events[2].handoffId;
  assert.doesNotMatch(await prompt(), /early decision|obsolete/);
  console.log('PASS: first handoff summary, budget, fallback, forwarded boundary and incremental return');
}
