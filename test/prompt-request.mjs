import assert from 'node:assert/strict';
import { runPrompt, acceptPromptResult } from '../public/features/composer/prompt-request.js';

const input = { sessionId: 's', requestId: 'r', text: 'once' };
const task = { sessionId: 's', taskId: 'r', kind: 'prompt', status: 'succeeded', result: { stopReason: 'end_turn' } };
const early = await runPrompt('p', input, { request: async (_url, method, data) => {
  assert.equal(method, 'POST');
  assert.equal(data.async, true);
  acceptPromptResult('p', task);
  return { task: { ...task, status: 'running' } };
} });
assert.deepEqual(early.result, task.result);

let posts = 0, reads = 0;
const cancelled = await runPrompt('p', input, { checkMs: 1, request: async (url, method) => {
  if (method === 'POST') { posts++; throw new TypeError('lost acknowledgement'); }
  assert.match(url, /tasks\?sessionId=s&taskId=r$/);
  if (++reads === 1) throw new TypeError('temporarily disconnected');
  if (reads === 2) {
    acceptPromptResult('other', task);
    acceptPromptResult('p', { ...task, taskId: 'older' });
    return { ...task, status: 'running' };
  }
  return { ...task, status: 'cancelled', result: { stopReason: 'cancelled' } };
} });
assert.equal(cancelled.result.stopReason, 'cancelled');
assert.equal(posts, 1);
assert.equal(reads, 3);
await assert.rejects(runPrompt('p', input, {request: async () => ({ task: { ...task, status: 'failed', error: 'provider failed' } })}), /provider failed/);
await assert.rejects(runPrompt('p', input, {request: async () => ({ task: { ...task, status: 'unconfirmed' } })}), { code: 'result_unconfirmed' });
console.log('PASS: asynchronous prompts, early completion, isolated cancellation and lost acknowledgements without resubmission');
