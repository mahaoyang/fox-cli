import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { randomBytes, createCipheriv } from 'node:crypto';
import { factoryUsage, factoryUsageToken } from '../server/infrastructure/providers/factory-usage.mjs';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-factory-usage-'));
try {
  const dir = path.join(home, '.factory'); fs.mkdirSync(dir);
  const key = randomBytes(32), iv = randomBytes(16), cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify({ access_token: 'test-only-token' })), cipher.final()]);
  fs.writeFileSync(path.join(dir, 'auth.v2.key'), key.toString('base64'));
  fs.writeFileSync(path.join(dir, 'auth.v2.file'), [iv, cipher.getAuthTag(), body].map(b => b.toString('base64')).join(':'));
  assert.equal(factoryUsageToken(home), 'test-only-token');
  let calls = 0;
  const request = async route => { calls++; assert.equal(route, '/api/billing/limits'); return [JSON.stringify({ limits: { standard: { fiveHour: { usedPercent: 3, windowEnd: '2026-11-11T10:00:00Z' }, weekly: { usedPercent: 1 }, monthly: { usedPercent: 2 } }, core: {} }, extraUsageBalanceCents: 0 })]; };
  const usage = await factoryUsage({ home, request });
  assert.equal(usage.rateLimits.primary.usedPercent, 3); assert.equal(usage.rateLimits.secondary.windowDurationMins, 10080); assert.equal(usage.rateLimits.monthly.usedPercent, 2);
  assert.equal(usage.coreRateLimits.primary, null);
  await assert.rejects(factoryUsage({ home, request, assertProxy() { throw new Error('proxy stopped'); } }), /proxy stopped/); assert.equal(calls, 1);
  await assert.rejects(factoryUsage({ home, request: async () => { throw Object.assign(new Error('denied'), { status: 401 }); } }), /未授权/);
  console.log('PASS Factory credentials, quota windows, unknown Core, proxy guard and auth errors');
} finally { fs.rmSync(home, { recursive: true, force: true }); }
