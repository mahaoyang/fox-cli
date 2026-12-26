import { createCompactionManager } from '../server/application/tasks/compaction-jobs.mjs';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { configureAntigravitySessions } from '../server/infrastructure/providers/antigravity.mjs';
import { compactionText } from '../shared/policies/compaction.js';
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
assert.equal((await runCompaction('p', 's', { ...options, request: async (_, method) => method === 'POST' ? {status:'running'} : {status: ++longReads < 185 ? 'running' : 'completed'} })).status, 'completed');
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

// AGY 1.6.4 stayed silent for ~29s during a successful /compact. Exercise the
// production deadline and both protocol paths without making a paid request.
mock.timers.enable({ apis: ['setTimeout'] });
try {
  for (const native of [false, true]) {
    const events = [], calls = [], waiters = new Map();
    const adapter = { async call(method, params) {
      calls.push([method, params.prompt?.[0]?.text]);
      if (params.sessionId === 'hung') return new Promise(() => {});
      await new Promise(resolve => setTimeout(resolve, 29_000));
      return { compacted: true };
    } };
    const init = { agentCapabilities: { _meta: { fox: { extensionMethods: native ? ['session/compact'] : [] } } } };
    configureAntigravitySessions(adapter, { init });
    const jobs = createCompactionManager({
      waiters, operation: () => 'session/compact', logRuntime: event => events.push(event),
      rpc: (_, method, params) => adapter.call(method, params),
      notify: (_, method, params) => calls.push([method, params.sessionId]),
      settleCancelledPrompt: (_, sid) => calls.push(['fallback', sid]),
    });
    const slow = jobs.prepare('agy', 'slow')();
    const hung = jobs.prepare('agy', 'hung')();
    await new Promise(resolve => setImmediate(resolve));
    const expected = native ? ['session/compact', undefined] : ['session/prompt', '/compact'];
    assert.deepEqual(calls, [expected, expected]);
    mock.timers.tick(12_000);
    assert.equal(calls.length, 2);
    mock.timers.tick(17_000);
    assert.equal((await slow).status, 'completed');
    assert.equal(events[0].event, 'compact-end');
    assert.equal(events[0].timedOut, false);
    mock.timers.tick(80_999);
    assert.equal(calls.length, 2);
    mock.timers.tick(1);
    assert.deepEqual(calls.at(-1), ['session/cancel', 'hung']);
    mock.timers.tick(4999);
    assert.equal(calls.length, 3);
    mock.timers.tick(1);
    const result = await hung;
    assert.equal(result.status, 'unconfirmed');
    assert.match(compactionText(result), /^压缩结果未确认.*110 秒.*未确认停止/);
    assert.deepEqual(calls.slice(2), [['session/cancel', 'hung'], ['fallback', 'hung']]);
    assert.equal(events.at(-1).timedOut, true);
    assert.equal(waiters.size, 0);
  }
} finally { mock.timers.reset(); }
console.log('PASS: AGY prompt and native compaction allow silent progress, cancel at 110s and bound confirmation to 5s');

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
