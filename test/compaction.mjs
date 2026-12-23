import { createCompactionManager } from '../server/application/tasks/compaction-jobs.mjs';
import assert from 'node:assert/strict';
import { runCompaction } from '../public/features/composer/compaction.js';
const sleep = async () => {};
const options = { sleep, jobId: 'test-job' };
let posts = 0, reads = 0;
const outcome = await runCompaction('profile', 'original-session', { ...options, request: async (url, method, data) => {
  if (method === 'POST') { posts++; assert.equal(data.sessionId, 'original-session'); throw new TypeError('Failed to fetch'); }
  assert.equal(new URL(url, 'http://localhost').searchParams.get('jobId'), 'test-job');
  if (++reads <= 2) throw new TypeError('Failed to fetch');
  return { status: reads === 3 ? 'running' : 'completed' };
} });
assert.equal(outcome.status, 'completed');
assert.equal(posts, 1);
assert.equal(reads, 4);
reads = 0;
await assert.rejects(runCompaction('p', 's', { ...options, request: async (_, method) => {
  if (method === 'POST') return { status: 'running' };
  reads++; throw new TypeError('Failed to fetch');
} }), /连接中断/);
assert.equal(reads, 5);
await assert.rejects(runCompaction('p', 's', { ...options, request: async () => { throw new Error('请等待当前任务完成'); } }), /请等待当前任务完成/);
let longReads = 0;
assert.equal((await runCompaction('p', 's', { ...options, now: () => Number.MAX_SAFE_INTEGER, request: async (_, method) => method === 'POST' ? {status:'running'} : {status: ++longReads < 185 ? 'running' : 'completed'} })).status, 'completed');
assert.equal(longReads, 185, 'healthy running job must not become a false failure after three minutes');
console.log('PASS: compaction submission recovery, transient polling failures, bounded retries, session identity and no duplicate POST');

// An adapter that has exhausted its own confirmation window must not wait another 30s.
const manager = createCompactionManager({
  waiters: new Map(), operation: () => 'session/compact',
  rpc: () => ({ confirmationMissing: 'Antigravity未报告结果' }),
});
const pending = manager.prepare('p', 's')();
const missing = await Promise.race([pending, new Promise(resolve => setImmediate(resolve))]);
assert.equal(missing?.status, 'unconfirmed');
assert.equal(missing.error, 'Antigravity未报告结果');

// A provider running /compact as a prompt may exceed the native RPC deadline.
const slowPrompt = createCompactionManager({
  waiters: new Map(), operation: () => 'session/compact', timeoutMs: 5,
  providerTimeout: id => id === 'agy' ? 1000 : undefined,
  rpc: async () => { await new Promise(resolve => setTimeout(resolve, 20)); return { compacted: true }; },
  logRuntime: () => assert.fail('premature cancellation'),
});
assert.equal((await slowPrompt.prepare('agy', 's')()).status, 'completed');

// No RPC reply, no completion event. Only the affected session may be interrupted.
for (const confirmation of ['cancelled', 'completed', null]) {
  const waiters = new Map(), calls = [];
  const guarded = createCompactionManager({
    waiters, operation: () => 'session/compact', timeoutMs: 10, graceMs: 10,
    rpc: () => new Promise(() => {}),
    notify(id, method, { sessionId }) {
      calls.push([id, method, sessionId]);
      if (confirmation) waiters.get('p:s')({ status: confirmation });
    },
    settleCancelledPrompt: (id, sid) => calls.push([id, 'fallback', sid]),
  });
  const slow = guarded.prepare('p', 's')();
  const other = guarded.prepare('p', 'other')();
  waiters.get('p:other')({ status: 'completed' });
  assert.equal((await other).status, 'completed');
  const result = await slow;
  assert.equal(result.status, confirmation === 'completed' ? 'completed' : confirmation ? 'failed' : 'unconfirmed');
  if (confirmation !== 'completed') assert.match(result.error, /压缩超时/);
  assert.deepEqual(calls, confirmation ? [['p','session/cancel','s']] : [['p','session/cancel','s'], ['p','fallback','s']]);
  assert.equal(waiters.size, 0);
  assert.equal(guarded.isCancelling('p', 's'), false);
}
