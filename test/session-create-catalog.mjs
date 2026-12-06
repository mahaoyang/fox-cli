import { ensureWorkspace, discardEmptyWorkspace } from '../server/infrastructure/files/paths.mjs';
import { createProviderSessionProtocol } from '../server/infrastructure/providers/session-protocol.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSessionService } from '../server/application/sessions/create.mjs';

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-create-catalog-'));
let release;
const catalog = new Promise(resolve => { release = resolve; });
let calls = 0;
const service = createSessionService({
  normalizeDirectory: value => value, ensureWorkspace, discardEmptyWorkspace,
  lifecycle: { exclusive: (_id, fn) => fn() }, startAcp: async () => {},
  providerSessions: createProviderSessionProtocol({
    kiroModelRefreshes: new Map([['p', catalog]]), kiroModels: new Map(),
    rpc: async (_id, method) => { assert.equal(method, 'session/new'); calls++; return { sessionId: `s${calls}`, configOptions: [] }; },
  }),
  conversations: new Map(), sessions: new Map(),
  sessionRegistry: () => ({}), saveSessionRegistry() {}, rememberSession: () => ({}), saveConversations() {}, publish() {},
});
try {
  const item = { id: 'p', provider: 'kiro', settings: {} };
  await service.create(item, { cwd });
  assert.equal(calls, 1, 'default model creation does not await catalog');
  const explicit = service.create(item, { cwd, settings: { model: 'chosen-model' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1, 'explicit model retains catalog readiness check');
  release();
  await explicit;
  assert.equal(calls, 2);
  await assert.rejects(service.create(item, { cwd }, { clear: true, sessionId: 'missing' }), /当前会话不存在/);
  assert.equal(calls, 2, 'clear never creates an extra conversation when the original is missing');
  console.log('PASS: default creation bypasses catalog wait, explicit model preserves readiness');
} finally { release(); fs.rmSync(cwd, { recursive: true, force: true }); }
