import assert from 'node:assert/strict';
import { api } from '../public/modules/api.js';
const original = globalThis.fetch;
let calls = 0;
try {
  globalThis.fetch = async () => { if (++calls < 3) throw new TypeError('Failed to fetch'); return Response.json({ ok: true }); };
  const first = api('/api/state');
  const second = api('/api/state');
  assert.strictEqual(first, second, 'concurrent reads share retries');
  assert.deepEqual(await first, { ok: true });
  assert.equal(calls, 3);
  calls = 0;
  globalThis.fetch = async () => { calls++; throw new TypeError('Failed to fetch'); };
  await assert.rejects(api('/api/instances/p/prompt', 'POST', { text: 'hello' }), /操作结果尚未确认/);
  assert.equal(calls, 1, 'mutations are never replayed');
  calls = 0;
  await assert.rejects(api('/api/state', 'GET', undefined, { retry: false }), /无法连接本地服务/);
  assert.equal(calls, 1);
  calls = 0;
  globalThis.fetch = async () => { calls++; return Response.json({ error: 'busy' }, { status: 409 }); };
  await assert.rejects(api('/api/state'), /busy/);
  assert.equal(calls, 1, 'HTTP errors are not retried');
  calls = 0;
  globalThis.fetch = async () => { calls++; if (calls === 1) return { json: async () => { throw new TypeError('Failed to fetch'); } }; return Response.json({ ok: true }); };
  assert.deepEqual(await api('/api/instances/p/context', 'POST', { sessionId: 's' }), { ok: true });
  assert.equal(calls, 2, 'read-only body disconnections can recover');
  console.log('PASS: bounded network retry, coalesced reads, response-body recovery, no mutation replay and no HTTP retry');
} finally { globalThis.fetch = original; }
