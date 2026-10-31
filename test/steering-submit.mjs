import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/features/composer/prompting.js', import.meta.url), 'utf8');
const implementation = source.slice(source.indexOf('const steeringRequests = new Set();'), source.indexOf('async function sendPrompt()'));
let current = { id: 'a', sessionId: 'one' }, finish, calls = 0, drafts = 0;
const input = { value: '补充要求', style: {} }, notices = [];
const context = vm.createContext({
  state: { replyPending: true, cancelRequested: false, initialized: {} }, compacting: false,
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
input.value = '压缩时保留'; context.state.compacting = true; await submit(); assert.equal(calls, 3);
context.state.compacting = false; context.state.cancelRequested = true; await submit(); assert.equal(calls, 3);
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
