import { createProjectStorage } from '../server/infrastructure/files/projects.mjs';
import { listAttachments } from '../server/infrastructure/files/attachment-library.mjs';
import { readJson, writeJson } from '../server/infrastructure/persistence/json.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSessionLifecycle, validateRetention } from '../server/application/sessions/lifecycle.mjs';

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-lifecycle-'));
const instances = new Map([['p', { id: 'p' }]]), conversations = new Map([['p', new Map()]]), sessions = new Map();
const acpProcesses = new Map(), initializations = new Map();
const calls = [];
let failDelete = false, failClose = false;
let policy, inProgress = false, starts = 0, native = [], removed = [], saves = 0, reconnectGate;
const registry = {};
const caps = { list: {}, close: {}, delete: {} };
function connect() { acpProcesses.set('p', {}); initializations.set('p', { agentCapabilities: { sessionCapabilities: { ...caps } } }); }
function add(id, extra = {}) {
  const e = { sessionId: id, cwd: path.join(DATA, 'projects', id), createdAt: new Date().toISOString(), session: { sessionId: id, configOptions: [{ id: 'model', currentValue: 'saved-model' }] }, events: [{ saved: true }], workState: { autoCompact: true, threshold: 73, draft: 'draft', queue: [{ id: 'q', text: 'next' }] }, ...extra };
  conversations.get('p').set(id, e); registry[id] = e.cwd; native.push({ sessionId: id, cwd: e.cwd }); return e;
}
const deps = { projectStorage: createProjectStorage(DATA), listAttachments, readJson, writeJson,
  DATA, instances, conversations, sessions, acpProcesses, initializations, busy: () => inProgress,
  startAcp: async () => { starts++; connect(); }, reconnectSession: async () => { if (reconnectGate) await reconnectGate; },
  rpc: async (id, method, params) => { calls.push({ method, params }); if (method === 'session/close' && failClose) throw new Error('close failed'); if (method === 'session/delete' && failDelete) throw new Error('delete failed'); return {}; },
  listSavedSessions: async () => native, saveConversations: () => { saves++; }, publish: () => {},
  managedWorkspace: (cwd) => typeof cwd === 'string' && cwd.startsWith(path.join(DATA, 'projects') + path.sep),
  cleanupWorkspace: (sid, cwd) => { removed.push(cwd); return true; },
  sessionRegistry: () => ({ ...registry }), saveSessionRegistry: (next) => { for (const key of Object.keys(registry)) delete registry[key]; Object.assign(registry, next); },
  retention: () => policy,
  onRemoved: (id, sid) => assert.equal(conversations.get(id)?.has(sid), false, 'cleanup runs after catalog removal'),
};
try {
  let lifecycle = createSessionLifecycle(deps);
  assert.deepEqual(validateRetention(), { enabled: false, days: 30 });
  for (const invalid of [{ days: 0 }, { days: 1.5 }, { days: '30' }, { enabled: 'true' }]) assert.throws(() => validateRetention(invalid));
  const a = add('a'), b = add('b'), c = add('c'); sessions.set('p', 'b');
  const original = structuredClone(b);
  await lifecycle.archive('p', 'b');
  assert.equal(sessions.get('p'), 'a', 'select previous rather than first unconditionally');
  assert.equal(lifecycle.history('p').length, 1);
  assert.equal(starts, 0, 'archive is offline');
  assert.equal(removed.length, 0);
  const restored = await lifecycle.restore('p', 'b');
  assert.equal(starts, 0, 'restore is offline');
  assert.equal(restored, b, 'restore does not create another session');
  assert.deepEqual(restored.workState, original.workState);
  assert.deepEqual(restored.session, original.session);
  assert.deepEqual(restored.events, original.events);
  assert.equal(restored.archivedAt, undefined);
  await lifecycle.select('p', 'b'); assert.equal(starts, 0, 'local selection does not connect');
  inProgress = true; await assert.rejects(lifecycle.archive('p', 'b'), /停止/); inProgress = false;
  await assert.rejects(lifecycle.remove('p', 'b'), /先关闭会话/);
  await lifecycle.archive('p', 'b');
  await assert.rejects(lifecycle.select('p', 'b'), /先从历史恢复/);
  connect();
  await lifecycle.keep('p', 'b', true); assert.equal(b.keep, true);
  policy = { enabled: true, days: 30 };
  b.archivedAt = new Date(Date.now() - 31 * 86400000).toISOString();
  assert.equal(lifecycle.expirationPreview().expired, 0, 'kept records do not expire');
  await lifecycle.keep('p', 'b', false); assert.equal(lifecycle.expirationPreview().expired, 1);
  acpProcesses.clear();
  const previousStarts = starts;
  assert.deepEqual(await lifecycle.cleanup(), { deleted: 1, skipped: 0, failed: 0 });
  assert.ok(starts > previousStarts, 'owned native resources are collected even when initially offline');
  connect();
  assert.deepEqual(await lifecycle.cleanup(), { deleted: 0, skipped: 0, failed: 0 });
  assert.equal(removed.length, 0, 'automatic expiration retains files');
  native.push({ sessionId: 'b' }); lifecycle = createSessionLifecycle(deps);
  assert.equal(await lifecycle.sync('p'), 0, 'persisted tombstone prevents resurrection');
  const external = add('external', { cwd: '/external/project' }); await lifecycle.archive('p', external.sessionId);
  await assert.rejects(lifecycle.remove('p', external.sessionId, { cleanWorkspace: true }), /外部目录/);
  const shared = add('shared'), borrower = add('borrower', { cwd: shared.cwd });
  await lifecycle.archive('p', 'shared'); await lifecycle.archive('p', 'borrower');
  const sharedDelete = await lifecycle.remove('p', 'shared', { cleanWorkspace: true });
  assert.match(sharedDelete.warning, /其他会话/); assert.equal(removed.length, 0);
  assert.equal((await lifecycle.remove('p', 'borrower', { cleanWorkspace: true })).workspaceCleaned, true);
  initializations.get('p').agentCapabilities.sessionCapabilities = {};
  acpProcesses.clear();
  const deletionStarts = starts;
  await lifecycle.remove('p', 'external');
  assert.ok(starts >= deletionStarts);
  assert.ok(!conversations.get('p').has('external')); 
  assert.ok(native.some(e => e.sessionId === 'external'), 'fixture native list is independent of RPC stub');
  // Native list fixture is not mutated by the recording RPC stub.
  connect(); await lifecycle.archive('p', 'a'); await lifecycle.remove('p', 'a');
  assert.ok(native.some(e => e.sessionId === 'a'));
  native.push({ sessionId: 'imported', cwd: '/external/imported', title: 'Native' });
  assert.equal(await lifecycle.sync('p'), 1);
  assert.ok(lifecycle.history('p').some(e => e.sessionId === 'imported'));
  assert.equal(await lifecycle.sync('p'), 0, 'sync is idempotent');
  await lifecycle.restore('p', 'imported'); assert.equal(conversations.get('p').get('imported').workState.threshold, undefined);
  // Serialize native restore versus archive; a late restoration cannot undo archive.
  let release; reconnectGate = new Promise(resolve => { release = resolve; });
  const select = lifecycle.select('p', 'c', true);
  const archive = lifecycle.archive('p', 'c');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(lifecycle.isLocked('p'), true);
  release(); await select; await archive;
  assert.ok(c.archivedAt); assert.notEqual(sessions.get('p'), 'c');
  reconnectGate = null;
  // Expiration boundary uses archivedAt, not creation or background access time.
  await lifecycle.archive('p', 'imported');
  const imported = conversations.get('p').get('imported');
  imported.archivedAt = new Date(Date.now() - 29 * 86400000).toISOString();
  assert.equal(lifecycle.expirationPreview().expired, 0);
  imported.archivedAt = new Date(Date.now() - 30 * 86400000 - 1).toISOString();
  assert.equal(lifecycle.expirationPreview().expired, 1);
  await lifecycle.restore('p', 'imported'); assert.equal(lifecycle.expirationPreview().expired, 0);
  // Cache cleanup only consumes explicit deletion tombstones, never archives.
  connect();
  const leftover = add('deleted-leftover', { session: { nativeSessionId: 'native-leftover' } });
  await lifecycle.archive('p', leftover.sessionId);
  await lifecycle.remove('p', leftover.sessionId);
  const archived = add('archive-protected'); await lifecycle.archive('p', archived.sessionId);
  const sharedDeleted = add('deleted-shared');
  add('shared-owner', { cwd: sharedDeleted.cwd });
  await lifecycle.archive('p', sharedDeleted.sessionId); await lifecycle.remove('p', sharedDeleted.sessionId);
  const beforeCleanup = removed.length;
  acpProcesses.clear(); deps.listSavedSessions = async () => { throw new Error('Native list unavailable'); };
  lifecycle = createSessionLifecycle(deps);
  const sweep = await lifecycle.cleanupDeletedWorkspaces();
  assert.ok(sweep.cleaned >= 1);
  assert.ok(removed.slice(beforeCleanup).includes(leftover.cwd));
  assert.ok(!removed.slice(beforeCleanup).includes(archived.cwd), 'archived directory is protected');
  assert.ok(!removed.slice(beforeCleanup).includes(sharedDeleted.cwd), 'shared directory is protected');
  assert.ok(removed.slice(beforeCleanup).includes(a.cwd), 'native history does not govern project cleanup');
  const repeated = removed.length; await lifecycle.cleanupDeletedWorkspaces();
  assert.equal(removed.length, repeated, 'cleaned tombstones are not processed again');
  // Project runtime resources are owned; explicitly imported originals are not.
  connect();
  const owned = add('owned', { source: 'project' });
  failClose = true;
  await assert.rejects(lifecycle.archive('p', owned.sessionId), /close failed/);
  assert.equal(owned.archivedAt, undefined);
  failClose = false;
  const closeCount = calls.filter(c => c.method === 'session/close').length;
  await lifecycle.archive('p', owned.sessionId);
  assert.equal(calls.filter(c => c.method === 'session/close').length, closeCount + 1);
  failDelete = true;
  const failed = await lifecycle.remove('p', owned.sessionId);
  assert.match(failed.warning, /待回收/);
  assert.ok(!conversations.get('p').has('owned'));
  failDelete = false;
  await lifecycle.cleanupDeletedWorkspaces();
  assert.equal(JSON.parse(fs.readFileSync(path.join(DATA, 'session-tombstones.json'))).p.owned.nativePending, false);
  const originalImport = add('original-import', { source: 'imported' });
  await lifecycle.archive('p', originalImport.sessionId);
  await assert.rejects(lifecycle.remove('p', originalImport.sessionId, { cleanWorkspace: true }), /外部目录/);
  const deleteCount = calls.filter(c => c.method === 'session/delete').length;
  await lifecycle.remove('p', originalImport.sessionId);
  assert.equal(calls.filter(c => c.method === 'session/delete').length, deleteCount);
  assert.ok(saves > 0);
  // A migrated Codex native thread must stay removed even if list reports its
  // physical ID rather than its local alias after a later sync/restart.
  const movedAlias=add('moved-alias',{session:{sessionId:'moved-alias',nativeSessionId:'native-moved'}});
  await lifecycle.retireTransferred('p',movedAlias);
  native.push({sessionId:'native-moved'});
  deps.listSavedSessions = async () => native;
  lifecycle=createSessionLifecycle(deps);
  await lifecycle.sync('p');
  assert.equal(conversations.get('p').has('native-moved'),false);
  const keptHistory = add('bulk-kept', { archivedAt: new Date().toISOString(), keep: true, source: 'imported' });
  add('bulk-unkept', { archivedAt: new Date().toISOString(), source: 'imported' });
  const activeHistory = add('bulk-active');
  const preview = lifecycle.unkeptArchivedPreview();
  assert.ok(preview.archived >= 1);
  assert.ok(preview.kept >= 1);
  const cleared = await lifecycle.clearUnkeptArchived();
  assert.ok(cleared.deleted >= 1);
  assert.equal(conversations.get('p').has('bulk-unkept'), false);
  assert.equal(conversations.get('p').get('bulk-kept'), keptHistory);
  assert.equal(conversations.get('p').get('bulk-active'), activeHistory);
  assert.deepEqual(await lifecycle.remove('p', 'bulk-kept', { unkept: true }), { skipped: true });
  console.log('PASS: offline archive/restore, saved settings and queues, serialized lifecycle, source-aware native garbage collection/retry, imported resource protection, deletion tombstones, shared/external directories, expiration and retained history');
} finally { fs.rmSync(DATA, { recursive: true, force: true }); }
