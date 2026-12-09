import { agentFeatureMethod, currentAgentSession } from '../shared/policies/agent-features.js';
import { createAnnotationDrafts } from '../public/modules/annotation-drafts.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/features/composer/prompting.js', import.meta.url), 'utf8');
const implementation = source.slice(source.indexOf('const steeringRequests = new Map();'), source.indexOf('async function sendPrompt()'));
let current = { id: 'a', sessionId: 'one' }, finish, calls = 0, drafts = 0;
const activity = {};
const queuedMessages = [];
const input = { value: '补充要求', style: {} }, notices = [];
const work = new Map();
const annotations = createAnnotationDrafts({ get: key => work.get(key) || {}, set: (key, patch) => work.set(key, { ...work.get(key), ...patch }) });
const initialize = extensionMethods => ({ agentCapabilities: { _meta: { fox: { extensionMethods } } } });
const context = vm.createContext({
  annotations,
  prepareSnapshot: () => annotations.snapshot(`${current.id}:${current.sessionId}`, input.value),
  consumeSnapshot: sent => { annotations.consume(sent); if (sent.key === `${current.id}:${current.sessionId}` && input.value === sent.body) { input.value = ''; drafts++; } },
  promptHistory: { record: async () => {} },
  state: { replyPending: true, cancelRequested: false, initialized: initialize(['_session/steer']) }, compacting: false,
  activityFor: () => activity,
  addPromptToQueue: (text, target = current, options = {}) => { queuedMessages.push({ text, target: { ...target }, options }); if (target.id === current.id && target.sessionId === current.sessionId && input.value.trim() === text) input.value = ''; },
  hasPendingAttachments: () => false, stagingQueue: { has: () => false },
  shouldResumeQueue: () => activity.lastTaskStatus !== 'cancelled',
  selected: () => current, $: () => input, agentFeatureMethod, currentAgentSession,
  api: async (_url, _method, body) => { calls++; assert.equal(body.sessionId, 'one'); return new Promise((resolve, reject) => { finish = { resolve, reject }; }); },
  saveDraft: () => drafts++, toast: text => notices.push(text)
});
vm.runInContext(implementation, context);
const submit = () => vm.runInContext('steerPrompt()', context);
const first = submit(); await submit(); assert.equal(calls, 1, 'repeated Enter must not duplicate in-flight steering');
current = { id: 'b', sessionId: 'two' }; finish.resolve({}); await first;
assert.equal(input.value, '补充要求'); assert.equal(drafts, 0, 'late acknowledgement must not clear another draft');
current = { id: 'a', sessionId: 'one' };
const failed = submit(); finish.reject(new Error('任务已结束')); await failed;
assert.equal(input.value, '补充要求', 'rejected steering preserves input');
assert.equal(notices.at(-1).message, '任务已结束', 'failure keeps the Error object so notification scope survives');
const accepted = submit(); finish.resolve({}); await accepted;
assert.equal(input.value, ''); assert.equal(drafts, 1);
assert.equal(notices.length, 1, 'successful steering does not announce or imply injection');
input.value = '压缩时保留'; context.state.compacting = true; await submit(); assert.equal(calls, 3); assert.equal(queuedMessages.at(-1).text, '压缩时保留');
context.state.compacting = false; context.state.cancelRequested = true; input.value = '停止期间'; await submit(); assert.equal(calls, 3); assert.equal(queuedMessages.at(-1).text, '停止期间');
console.log('PASS: steering deduplication, session isolation, failure recovery, silent acceptance and busy guards');
context.state.cancelRequested = false;
context.state.initialized = initialize([]);
let queued = '';
context.addPromptToQueue = text => { queued = text; input.value = ''; };
input.value = '协议不支持时排队';
await submit();
assert.equal(queued, '协议不支持时排队');
assert.equal(input.value, '');
assert.equal(calls, 3, 'unsupported steering must not call RPC');
assert.equal(notices.length, 1, 'queue fallback must not show a notice');

context.addPromptToQueue = (text, target, options) => queuedMessages.push({ text, target, options });
context.state.initialized = initialize(['_session/steer']);
input.value = 'CLI 明确拒绝';
const rejected = submit();
current = { id: 'b', sessionId: 'two' };
input.value = '新会话草稿';
finish.reject(Object.assign(new Error('不接受插话'), { code: 'steer_rejected' }));
await rejected;
assert.equal(queuedMessages.at(-1).target.id, 'a');
assert.equal(queuedMessages.at(-1).target.sessionId, 'one');
assert.equal(input.value, '新会话草稿');
current = { id: 'a', sessionId: 'one' };
input.value = '停止后拒绝';
const stopped = submit(); activity.lastTaskStatus = 'cancelled';
finish.reject(Object.assign(new Error('任务结束'), { code: 'steer_rejected' }));
// Restore the real queue spy after the unsupported-extension scenario.
context.addPromptToQueue = (text, target, options) => queuedMessages.push({ text, target, options });
await stopped;
assert.equal(queuedMessages.at(-1).options.resume, false, 'late rejection cannot restart cancelled work');
console.log('PASS: definite rejection fallback, captured conversation and stopped-queue preservation');

// Exercise the real enqueue path as well as the steering decision, so paused
// work and drafts edited during an in-flight request are covered together.
const queueSource = source.slice(source.indexOf('function shouldResumeQueue('), source.indexOf('async function ensureSession('));
const activities = new Map(), queues = new Map(), resumed = [];
let mountWrite = Promise.resolve();
current = { id: 'a', sessionId: 'one' };
const queueContext = vm.createContext({
  selected: () => current, $: () => input, crypto: { randomUUID: () => String(Math.random()) },
  queueKey: () => `${current.id}:${current.sessionId}`, promptQueues: queues,
  activityFor: key => { if (!activities.has(key)) activities.set(key, {}); return activities.get(key); },
  saveDraft() {}, persistChatWork() {}, renderQueue() {}, resources: { flush: async () => true },
  conversationScope: { capture: () => () => true },
  sessionTools: { flushMounts: () => mountWrite },
  toast: error => { throw error; },
  queueClient: { wake: (item, sid) => resumed.push(`${item.id}:${sid}`) },
});
vm.runInContext(queueSource, queueContext);
input.value = '第一条';
let releaseMountWrite;
mountWrite = new Promise(resolve => { releaseMountWrite = resolve; });
const firstEnqueue = vm.runInContext('addPromptToQueue("第一条")', queueContext);
assert.equal(queues.size, 0, 'the message waits for the session mount write');
releaseMountWrite();
await firstEnqueue;
assert.equal(resumed.length, 1, 'an idle new queue starts automatically');
activities.get('a:one').queueMayContinue = false;
input.value = '暂停队列追加';
await vm.runInContext('addPromptToQueue("暂停队列追加")', queueContext);
assert.equal(resumed.length, 1, 'adding to a paused queue does not resume it');
activities.get('a:one').busy = true;
activities.get('a:one').cancelRequested = true;
input.value = '停止期间追加';
await vm.runInContext('addPromptToQueue("停止期间追加")', queueContext);
assert.equal(resumed.length, 1, 'stopping always retains the queue');
current = { id: 'b', sessionId: 'two' }; input.value = '后来编辑的草稿';
await vm.runInContext('addPromptToQueue("迟到拒绝", {id:"a",sessionId:"one"}, {resume:false})', queueContext);
assert.equal(input.value, '后来编辑的草稿');
assert.equal(queues.get('a:one').at(-1).text, '迟到拒绝');
assert.equal(queues.has('b:two'), false);
console.log('PASS: automatic idle queue, paused additions, stop retention and background enqueue isolation');

activities.get('a:one').cancelRequested = false;
activities.get('a:one').busy = false;
activities.get('a:one').queueMayContinue = true;
await vm.runInContext('addPromptToQueue("自动压缩后提交", {id:"a",sessionId:"one"})', queueContext);
assert.equal(resumed.length, 2, 'existing work without an explicit pause must resume even after the reply has ended');
activities.get('a:one').queueMayContinue = false;
await vm.runInContext('addPromptToQueue("失败后提交", {id:"a",sessionId:"one"})', queueContext);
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
  state: sendState, annotations,
  isClearing: () => clearing,
  clearConversation: options => { clearRequests.push(options.slash); },
  selected: () => ({ id: 'a', sessionId: 'one', provider: 'antigravity' }),
  conversationScope: { capture: () => () => true },
  queueKey: () => key, activityFor: () => sendState, activeQueue: () => [], stagingQueue: staged,
  captureSnapshot: () => annotations.snapshot(key, input.value),
  prepareSnapshot: () => annotations.snapshot(key, input.value),
  consumeSnapshot: () => { input.value = ''; },
  ensureSession: async () => true, renderMessages() {}, renderCancelReply() {},
  promptHistory: { record() {} },
  executePrompt: async text => { delivered.push(text); sendState.busy = false; return 'completed'; },
  resources: { get: () => ({}) }, restoreRunningTask() {},
  addPromptToQueue: async text => { delivered.push(text); queuedCommands.push(text); },
  hasPendingAttachments: text => text.includes(attachment),
  resolvePendingAttachments: () => upload,
  captureUserInput: text => ({ resolve: async () => text.includes(attachment) ? upload : text }),
  restoreDraft: (_key, text) => { input.value = text; },
  stripPendingTokens: text => text.replace(attachment, '').trim(),
  toast: error => notices.push(error),
});
vm.runInContext(stagingSource + sendSource, sendContext);
const send = () => vm.runInContext('sendPrompt()', sendContext);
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
console.log('PASS: Enter sends immediately and stages pending attachments and subsequent messages in order');

input.value = '/mode plan 后续指令';
await send();
assert.deepEqual(queuedCommands, ['已上传的附件', '后一条', '/mode plan 后续指令']);
console.log('PASS: Enter submits a compound mode and prompt as one command to the server queue');

let rejectUpload;
upload = new Promise((_resolve, reject) => { rejectUpload = reject; });
input.value = `请看这张图 ${attachment}`;
await send();
rejectUpload(new Error('附件上传失败'));
await new Promise(resolve => setImmediate(resolve));
assert.equal(staged.list(key).length, 0);
assert.equal(input.value, '请看这张图');
assert.equal(notices.at(-1).message, '附件上传失败');
assert.deepEqual(delivered, ['AGY 普通消息', '已上传的附件', '后一条', '/mode plan 后续指令']);
console.log('PASS: upload failure restores the draft without sending an incomplete prompt');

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
