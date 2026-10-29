import assert from 'node:assert/strict';
import { runCompaction } from '../public/modules/compaction.js';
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
await assert.rejects(runCompaction('p', 's', { ...options, now: (() => { let time = 0; return () => (time += 180000); })(), request: async () => ({ status: 'running' }) }), /结果暂未确认/);
console.log('PASS: compaction submission recovery, transient polling failures, bounded retries, session identity and no duplicate POST');
