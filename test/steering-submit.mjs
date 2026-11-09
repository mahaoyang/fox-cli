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
const context = vm.createContext({
  annotations,
  prepareSnapshot: () => annotations.snapshot(`${current.id}:${current.sessionId}`, input.value),
  consumeSnapshot: sent => { annotations.consume(sent); if (sent.key === `${current.id}:${current.sessionId}` && input.value === sent.body) { input.value = ''; drafts++; } },
  promptHistory: { record: async () => {} },
  state: { replyPending: true, cancelRequested: false, initialized: {} }, compacting: false,
  activityFor: () => activity,
  addPromptToQueue: (text, target = current, options = {}) => { queuedMessages.push({ text, target: { ...target }, options }); if (target.id === current.id && target.sessionId === current.sessionId && input.value.trim() === text) input.value = ''; },
  selected: () => current, $: () => input, extensions: () => ['_session/steer'],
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
context.extensions = () => [];
let queued = '';
context.addPromptToQueue = text => { queued = text; input.value = ''; };
input.value = '协议不支持时排队';
await submit();
assert.equal(queued, '协议不支持时排队');
assert.equal(input.value, '');
assert.equal(calls, 3, 'unsupported steering must not call RPC');
assert.equal(notices.length, 1, 'queue fallback must not show a notice');

context.addPromptToQueue = (text, target, options) => queuedMessages.push({ text, target, options });
context.extensions = () => ['_session/steer'];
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
current = { id: 'a', sessionId: 'one' };
const queueContext = vm.createContext({
  selected: () => current, $: () => input, crypto: { randomUUID: () => String(Math.random()) },
  queueKey: () => `${current.id}:${current.sessionId}`, promptQueues: queues,
  activityFor: key => { if (!activities.has(key)) activities.set(key, {}); return activities.get(key); },
  saveDraft() {}, persistChatWork() {}, renderQueue() {}, resources: { flush: async () => true },
  queueClient: { resume: (item, sid) => resumed.push(`${item.id}:${sid}`) },
});
vm.runInContext(queueSource, queueContext);
input.value = '第一条';
vm.runInContext('addPromptToQueue("第一条")', queueContext);
assert.equal(resumed.length, 1, 'an idle new queue starts automatically');
activities.get('a:one').queuePauseReason = 'user';
input.value = '暂停队列追加';
vm.runInContext('addPromptToQueue("暂停队列追加")', queueContext);
assert.equal(resumed.length, 1, 'adding to a paused queue does not resume it');
activities.get('a:one').busy = true;
activities.get('a:one').cancelRequested = true;
input.value = '停止期间追加';
vm.runInContext('addPromptToQueue("停止期间追加")', queueContext);
assert.equal(resumed.length, 1, 'stopping always retains the queue');
current = { id: 'b', sessionId: 'two' }; input.value = '后来编辑的草稿';
vm.runInContext('addPromptToQueue("迟到拒绝", {id:"a",sessionId:"one"}, {resume:false})', queueContext);
assert.equal(input.value, '后来编辑的草稿');
assert.equal(queues.get('a:one').at(-1).text, '迟到拒绝');
assert.equal(queues.has('b:two'), false);
console.log('PASS: automatic idle queue, paused additions, stop retention and background enqueue isolation');

activities.get('a:one').cancelRequested = false;
activities.get('a:one').busy = false;
activities.get('a:one').queuePauseReason = null;
vm.runInContext('addPromptToQueue("自动压缩后提交", {id:"a",sessionId:"one"})', queueContext);
assert.equal(resumed.length, 2, 'existing work without an explicit pause must resume even after the reply has ended');
activities.get('a:one').queuePauseReason = 'failure';
vm.runInContext('addPromptToQueue("失败后提交", {id:"a",sessionId:"one"})', queueContext);
assert.equal(resumed.length, 2, 'a failure pause survives new input');
