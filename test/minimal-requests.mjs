import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { createCredits } from '../public/features/usage/credits.js';
import { createPromptService } from '../server/application/tasks/prompt.mjs';
import { createSessionRunner } from '../server/foundation/task-runner.mjs';

const button = () => ({ dataset: {}, textContent: '', innerHTML: '', title: '', hasChildNodes: () => false, setAttribute() {}, removeAttribute() {}, append() {} });
const visible = button(), originalDocument = globalThis.document, originalFetch = globalThis.fetch;
let requests = 0, respond;
try {
  globalThis.document = { querySelector: () => visible, createElement: button };
  globalThis.fetch = async () => { requests++; return new Promise(resolve => { respond = resolve; }); };
  const item = { id: 'p', provider: 'kiro', status: 'running' };
  const credits = createCredits({ state: { selected: 'p', instances: [item] }, selected: () => item, focused: () => item, renderList() {}, renderAccountStats() {}, maybeAutoSwitch() {} });
  for (let n = 0; n < 20; n++) await credits.refreshCredits();
  assert.equal(requests, 0, 'navigation and turn completion use cached quota only');
  const refresh = credits.refreshCredits(true);
  await credits.refreshCredits(true);
  assert.equal(requests, 1, 'repeated explicit clicks share the pending refresh');
  respond(Response.json({ usage: { provider: 'kiro', usageBreakdowns: [{ resourceType: 'CREDIT', limit: 100, used: 20 }] } }));
  await refresh;
  await credits.refreshCredits();
  assert.equal(requests, 1, 'cached display does not start another request');
  globalThis.fetch = async () => { requests++; throw new TypeError('offline'); };
  await credits.refreshCredits(true);
  assert.equal(requests, 2, 'optional quota queries do not retry on network failure');
} finally {
  globalThis.document = originalDocument;
  globalThis.fetch = originalFetch;
}

const entry = { sessionId: 's', cwd: process.cwd(), events: [] }, calls = [];
const runner = createSessionRunner();
const service = createPromptService({
  runner, conversations: new Map([['p', new Map([['s', entry]])]]),
  lifecycle: { isLocked: () => false }, initializations: new Map(), cancellingPrompts: new Set(),
  publish() {}, saveConversations() {},
  rpc: async (_id, method) => { calls.push(method); return { stopReason: 'end_turn' }; },
});
await service.start({ id: 'p', provider: 'kiro' }, 's', { text: 'hello' }).promise;
await setImmediate();
assert.deepEqual(calls, ['session/prompt'], 'ordinary turn sends one prompt and no balance/context side requests');
assert.equal(runner.busy('p'), false);
console.log('PASS: one prompt per turn, no automatic quota fetches, explicit refresh coalescing and no optional retries');
