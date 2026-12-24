import { QUEUE_LIMIT } from '../shared/contracts/work-state.js';
import { createAnnotationDrafts } from '../public/features/composer/annotation-drafts.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/features/composer/prompting.js', import.meta.url), 'utf8');
let current = { id: 'a', sessionId: 'one' };
const input = { value: '' }, notices = [];
const work = new Map();
const annotations = createAnnotationDrafts({ get: key => work.get(key) || {}, set: (key, patch) => work.set(key, { ...work.get(key), ...patch }) });

const consumeSource = source.slice(source.indexOf('function consumeMessage('), source.indexOf('function consumeSnapshot('));
let follows = 0;
const viewport = { followSend() { follows++; } };
const queueSource = source.slice(source.indexOf('function shouldResumeQueue('), source.indexOf('async function ensureSession('));
const activities = new Map(), queues = new Map(), resumed = [];
let mountWrite = Promise.resolve(), flush = Promise.resolve(true);
current = { id: 'a', sessionId: 'one' };
const queueContext = vm.createContext({
  transcript: viewport,
  selected: () => current, $: () => input, crypto: { randomUUID: () => String(Math.random()) },
  queueKey: () => `${current.id}:${current.sessionId}`, promptQueues: queues,
  activityFor: key => { if (!activities.has(key)) activities.set(key, {}); return activities.get(key); },
  saveDraft() {}, persistChatWork() {}, renderQueue() {}, resources: { flush: () => flush, records: { has: () => true } },
  conversationScope: { capture: () => () => true },
  annotations,
  consumeSnapshot: snapshot => { if (input.value === snapshot.body) input.value = ''; },
  sessionTools: { flushMounts: () => mountWrite },
  toast: error => { throw error; },
  queueClient: { wake: (item, sid) => resumed.push(`${item.id}:${sid}`) },
});
vm.runInContext(consumeSource + queueSource, queueContext);
input.value = '第一条';
let releaseMountWrite;
mountWrite = new Promise(resolve => { releaseMountWrite = resolve; });
const firstEnqueue = vm.runInContext('addPromptToQueue("第一条", selected(), {requestId:"第一条"})', queueContext);
assert.equal(queues.size, 0, 'the message waits for the session mount write');
releaseMountWrite();
await firstEnqueue;
assert.equal(resumed.length, 1, 'an idle new queue starts automatically');
activities.get('a:one').queueMayContinue = false;
input.value = '暂停队列追加';
await vm.runInContext('addPromptToQueue("暂停队列追加", selected(), {requestId:"暂停队列追加"})', queueContext);
assert.equal(resumed.length, 1, 'adding to a paused queue does not resume it');
activities.get('a:one').busy = true;
activities.get('a:one').cancelRequested = true;
input.value = '停止期间追加';
await vm.runInContext('addPromptToQueue("停止期间追加", selected(), {requestId:"停止期间追加"})', queueContext);
assert.equal(resumed.length, 1, 'stopping always retains the queue');
current = { id: 'b', sessionId: 'two' }; input.value = '后来编辑的草稿';
await vm.runInContext('addPromptToQueue("迟到拒绝", {id:"a",sessionId:"one"}, {requestId:"late"})', queueContext);
assert.equal(input.value, '后来编辑的草稿');
assert.equal(queues.get('a:one').at(-1).text, '迟到拒绝');
assert.equal(queues.has('b:two'), false);
let finishFlush;
flush = new Promise(resolve => { finishFlush = resolve; });
current = { id: 'b', sessionId: 'two' };
input.value = '等待慢速保存';
const slowEnqueue = vm.runInContext('addPromptToQueue("等待慢速保存", selected(), {sent: annotations.snapshot("b:two", "等待慢速保存")})', queueContext);
await new Promise(resolve => setImmediate(resolve));
assert.equal(queues.get('b:two').at(-1).text, '等待慢速保存');
assert.equal(follows, 1, 'only the local queue submission starts following, before persistence finishes');
assert.equal(input.value, '', 'a visible queue entry consumes its draft before the write completes');
activities.set('b:two', { queueMayContinue: false });
finishFlush(true);
await slowEnqueue;
queues.delete('b:two');
console.log('PASS: automatic idle queue, paused additions, stop retention and background enqueue isolation');

activities.get('a:one').cancelRequested = false;
activities.get('a:one').busy = false;
activities.get('a:one').queueMayContinue = true;
await vm.runInContext('addPromptToQueue("自动压缩后提交", {id:"a",sessionId:"one"}, {requestId:"after-compact"})', queueContext);
assert.equal(resumed.length, 2, 'existing work without an explicit pause must resume even after the reply has ended');
activities.get('a:one').queueMayContinue = false;
await vm.runInContext('addPromptToQueue("失败后提交", {id:"a",sessionId:"one"}, {requestId:"after-failure"})', queueContext);
assert.equal(resumed.length, 2, 'a failure pause survives new input');

input.value = '下一份草稿';
await vm.runInContext('addPromptToQueue("已捕获", {id:"b",sessionId:"two"}, {requestId:"captured"})', queueContext);
await vm.runInContext('addPromptToQueue("已捕获", {id:"b",sessionId:"two"}, {requestId:"captured"})', queueContext);
assert.equal(input.value, '下一份草稿');
assert.equal(queues.get('b:two').length, 1, 'an already captured submission retains its identity');
assert.equal(queues.get('b:two')[0].id, 'captured');

// Exercise Enter with a live staging queue and an upload that finishes later.
const { createStagingQueue } = await import('../public/features/composer/staging-queue.js');
const { randomUUID } = await import('node:crypto');
globalThis.crypto ??= { randomUUID };
const staged = createStagingQueue();
const sendSource = source.slice(source.indexOf('const submitting = new Set();'), source.indexOf('const promptHistory = createComposerHistory'));
const stagingSource = source.slice(source.indexOf('  function queueStagedPrompt('), source.indexOf('  async function promptRequest('));
const key = 'a:one';
const attachment = '⟦上传中:test:photo.png⟧';
let finishUpload, upload = new Promise(resolve => { finishUpload = resolve; });
const delivered = [], queuedCommands = [], clearRequests = [];
let clearing = false;
const sendState = { busy: false, messages: [] };
const sendContext = vm.createContext({
  transcript: viewport,
  state: sendState, annotations,
  isClearing: () => clearing,
  clearConversation: options => { clearRequests.push(options.slash); },
  selected: () => ({ id: 'a', sessionId: 'one', provider: 'antigravity' }),
  conversationScope: { capture: () => () => true },
  queueKey: () => key, activityFor: () => sendState, activeQueue: () => [], pendingQueue: () => staged.list(key), QUEUE_LIMIT, stagingQueue: staged,
  captureSnapshot: () => annotations.snapshot(key, input.value),
  prepareSnapshot: snapshot => snapshot,
  consumeSnapshot: () => { input.value = ''; },
  ensureSession: async () => true, renderMessages() {}, renderCancelReply() {},
  promptHistory: { record() {} },
  executePrompt: async text => { delivered.push(text); sendState.busy = false; return 'completed'; },
  resources: { get: () => ({}), records: { has: () => true } }, restoreRunningTask() {},
  addPromptToQueue: async (text, _target, options) => { delivered.push(text); queuedCommands.push(text); options?.onQueued?.(); },
  hasPendingAttachments: text => text.includes(attachment),
  resolvePendingAttachments: () => upload,
  captureUserInput: text => ({ resolve: async () => text.includes(attachment) ? upload : text }),
  restoreDraft: (_key, text) => { input.value = text; },
  stripPendingTokens: text => text.replace(attachment, '').trim(),
  toast: error => notices.push(error),
});
vm.runInContext(consumeSource + stagingSource + sendSource, sendContext);
const send = () => vm.runInContext('sendPrompt()', sendContext);
follows = 0;
input.value = '/clear';
sendState.busy = true;
await send();
sendState.busy = false;
assert.deepEqual(clearRequests, [true]);
assert.equal(delivered.length, 0, '/clear uses the scoped clear flow, even during a reply');
clearing = true;
input.value = '保留这份草稿';
await send();
assert.equal(input.value, '保留这份草稿');
assert.equal(delivered.length, 0, 'sending waits while the old session is being replaced');
clearing = false;
assert.equal(follows, 0, 'clear and blocked submissions preserve the reading anchor');
input.value = 'AGY 普通消息';
await send();
assert.deepEqual(delivered, ['AGY 普通消息']);
input.value = attachment;
await send();
assert.equal(staged.list(key)[0].text, attachment, 'idle Enter must wait in the staging queue');
assert.deepEqual(delivered, ['AGY 普通消息'], 'nothing is sent while the attachment is uploading');
assert.equal(sendState.busy, false);
assert.deepEqual(sendState.messages.map(message => message.text), ['AGY 普通消息']);
input.value = '后一条';
await send();
assert.equal(staged.list(key).length, 2);
finishUpload('已上传的附件');
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(delivered, ['AGY 普通消息', '已上传的附件', '后一条']);
assert.equal(staged.list(key).length, 0);
assert.equal(follows, 3, 'direct and staged sends each follow once, never on handoff');
console.log('PASS: Enter sends immediately and stages pending attachments and subsequent messages in order');

input.value = '/mode plan 后续指令';
await send();
assert.deepEqual(queuedCommands, ['已上传的附件', '后一条', '/mode plan 后续指令']);
console.log('PASS: Enter submits a compound mode and prompt as one command to the server queue');

sendState.busy = true;
sendState.replyPending = true;
input.value = '回复中提交';
let releaseSession;
sendContext.ensureSession = () => new Promise(resolve => { releaseSession = resolve; });
const pendingSend = send();
assert.equal(input.value, '回复中提交', 'the draft stays recoverable during session preflight');
input.value = '准备连接期间输入的新草稿';
releaseSession(true);
await pendingSend;
sendContext.ensureSession = async () => true;
assert.equal(queuedCommands.at(-1), '回复中提交');
assert.equal(input.value, '准备连接期间输入的新草稿');
assert.equal(sendState.messages.some(message => message.text === '回复中提交'), false);
sendState.busy = false;
sendState.replyPending = false;


let rejectUpload;
upload = new Promise((_resolve, reject) => { rejectUpload = reject; });
input.value = `请看这张图 ${attachment}`;
await send();
rejectUpload(new Error('附件上传失败'));
await new Promise(resolve => setImmediate(resolve));
assert.equal(staged.list(key).length, 0);
assert.equal(input.value, '请看这张图');
assert.equal(notices.at(-1).message, '附件上传失败');
assert.deepEqual(delivered, ['AGY 普通消息', '已上传的附件', '后一条', '/mode plan 后续指令', '回复中提交']);
console.log('PASS: upload failure restores the draft without sending an incomplete prompt');

const realEnqueue = sendContext.addPromptToQueue;
sendContext.addPromptToQueue = async () => { throw new Error('挂载未保存'); };
upload = Promise.resolve('已上传的附件');
input.value = attachment;
await send();
await staged.wait(key);
assert.equal(input.value, '已上传的附件', 'a failed handoff preserves the resolved attachment in the draft');
assert.equal(notices.at(-1).message, '挂载未保存');
assert.equal(staged.list(key).length, 0);
sendContext.addPromptToQueue = realEnqueue;

input.value = '发送准备被打断';
sendContext.executePrompt = async () => undefined;
const messagesBeforePreflight = sendState.messages.length;
await send();
assert.equal(input.value, '发送准备被打断');
assert.equal(sendState.messages.length, messagesBeforePreflight);
assert.equal(sendState.busy, false);

const executionSource = source.slice(source.indexOf('async function executePrompt('), source.indexOf('const { consumeDraft'));
const originalMessage = { role: 'assistant', text: '前一轮' };
const pendingMessage = { role: 'user', text: '然后是封面' };
const submission = { id: 'cover-request', key: 'a:one', body: pendingMessage.text };
current = { id: 'a', sessionId: 'one', status: 'running' };
activities.set(submission.key, { busy: true, queueMayContinue: false });
queues.set(submission.key, [{ id: 'earlier', text: '待处理' }]);
const transcript = { messages: [originalMessage, pendingMessage] };
let finishDirect;
Object.assign(queueContext, {
  annotations, state: transcript, renderCancelReply() {}, renderMessages() {}, restoreRunningTask() {},
  applyPendingModelOptions: async () => true, refreshCredits() {},
  consumeSnapshot() {},
  restoreDraft: (_key, text) => { input.value = text; },
  QUEUE_BUSY: 'queue_busy', RESULT_UNCONFIRMED: 'result_unconfirmed',
  promptRequest: () => new Promise((_resolve, reject) => { finishDirect = reject; }),
  submission, pendingMessage,
});
vm.runInContext(executionSource, queueContext);
const execute = () => vm.runInContext('executePrompt(pendingMessage.text, false, submission, pendingMessage)', queueContext);
const wakeCount = resumed.length;
const activeSend = execute();
await new Promise(resolve => setImmediate(resolve));
finishDirect(Object.assign(new Error('队列忙'), { code: 'queue_busy' }));
assert.equal(await activeSend, 'queued');
assert.deepEqual(transcript.messages, [originalMessage], 'remove only the optimistic message');
assert.deepEqual(queues.get(submission.key).map(command => command.id).join(','), 'earlier,cover-request');
assert.equal(resumed.length, wakeCount, 'automatic handoff respects a paused queue');

transcript.messages.push(pendingMessage);
const uncertainSend = execute();
await new Promise(resolve => setImmediate(resolve));
finishDirect(Object.assign(new Error('发送结果待核实'), { code: 'result_unconfirmed' }));
assert.equal(await uncertainSend, 'completed');
assert.equal(queues.get(submission.key).length, 2, 'uncertain submissions must never be enqueued again');
assert.equal(transcript.messages.at(-1).text, '发送结果待核实');
console.log('PASS: explicit queue ownership defers a direct send without a duplicate transcript entry or queue resume');


const stagedHandoff = createStagingQueue();
let cleaned = 0, attempted = 0;
const canceledBeforeStart = stagedHandoff.enqueue('b:two', {
  text: 'cancel before upload',
  resolve: async () => { attempted++; return 'unused'; },
  commit: async () => assert.fail('canceled work must not commit'),
  onFinally: () => cleaned++,
});
stagedHandoff.cancel('b:two', canceledBeforeStart.id);
await stagedHandoff.wait('b:two');
assert.equal(attempted, 0);
assert.equal(cleaned, 1, 'cancel before start still releases the submission');

let beginUpload;
const uploadStarted = new Promise(resolve => { beginUpload = resolve; });
const stalled = stagedHandoff.enqueue('b:two', {
  text: 'stalled upload',
  resolve: () => { beginUpload(); return new Promise(() => {}); },
  commit: () => assert.fail('canceled upload must not commit'),
});
await uploadStarted;
let followerCommitted = false;
stagedHandoff.enqueue('b:two', {
  text: 'following message',
  resolve: async () => 'following message',
  commit: () => { followerCommitted = true; },
});
stagedHandoff.cancel('b:two', stalled.id);
await new Promise(resolve => setImmediate(resolve));
assert.equal(followerCommitted, true, 'canceled upload must release the following submission');

let enterCommit, finishMounts;
const committing = new Promise(resolve => { enterCommit = resolve; });
mountWrite = new Promise(resolve => { finishMounts = resolve; });
const queueLength = queues.get('b:two').length;
stagedHandoff.enqueue('b:two', {
  text: 'uploaded attachment',
  resolve: async () => 'resolved attachment',
  async commit(text, handoff) {
    Object.assign(queueContext, { stagedText: text, handoff });
    const commit = vm.runInContext('addPromptToQueue(stagedText, {id:"b",sessionId:"two"}, {requestId:"aborted-handoff", ...handoff})', queueContext);
    enterCommit();
    await commit;
  },
});
await committing;
assert.equal(stagedHandoff.list('b:two').length, 1, 'handoff remains visible until the queue owns it');
stagedHandoff.discard('b', 'two');
finishMounts();
await stagedHandoff.wait('b:two');
assert.equal(queues.get('b:two').length, queueLength, 'clear during handoff cannot resurrect the submission');
console.log('PASS: waiting submissions release on cancel and are discarded during mount persistence');

sendContext.activeQueue = () => Array.from({ length: QUEUE_LIMIT });
input.value = '保留超限输入';
await send();
assert.equal(input.value, '保留超限输入');
assert.match(notices.at(-1), /队列已满/);
queueContext.resources.failure = () => ({ status: 413, message: '保存超限' });
queueContext.reportQueueAttention = (_, message) => notices.push(message);
queueContext.restoreDraft = (_, body) => { input.value = body; };
flush = Promise.resolve(false);
await vm.runInContext('addPromptToQueue("保留超限输入", selected(), {sent: annotations.snapshot("b:two", "保留超限输入")})', queueContext);
assert.equal(input.value, '保留超限输入');
assert.equal(queues.get('b:two').length, queueLength);
assert.equal(notices.at(-1), '保存超限');
