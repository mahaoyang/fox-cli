import { agentSessionCapability } from '../../../shared/policies/agent-features.js';
import { validateRetention } from '../../domain/retention.mjs';
export { validateRetention } from '../../domain/retention.mjs';
import { createConversationState } from '../state/catalog.mjs';
import { conversationMetadata } from '../../domain/conversation-record.mjs';
import { createSessionOperations } from '../../foundation/operations.mjs';
import { sessionWorkSettings } from '../../../shared/policies/settings.js';
import { copySettings } from '../../domain/creation-settings.mjs';
import path from 'node:path';

// Session operations serialize per conversation; profile operations fence all sessions.
// Local records remain authoritative even if a CLI cannot list/load its history.
export function createSessionLifecycle(deps) {
  const { DATA, projectStorage, instances, conversations, sessions, busy,
    startAcp, reconnectSession, listSavedSessions, saveConversations, checkpointConversations = saveConversations, publish,
    acpProcesses, initializations, rpc, deleteAntigravitySession,
    listAttachments, readJson, writeJson, managedWorkspace, cleanupWorkspace, sessionRegistry, saveSessionRegistry, retention } = deps;
  const conversationState = deps.conversationState || createConversationState({ conversations, sessions });
  const file = path.join(DATA, 'session-tombstones.json');
  const tombstones = readJson(file, {});
  const now = () => new Date().toISOString();
  const rows = id => [...(conversations.get(id)?.values() || [])];
  function get(id, sid) {
    const entry = conversations.get(id)?.get(sid);
    if (!entry) throw new Error('会话不存在或已删除');
    return entry;
  }
  function requireIdle(id, sessionId) {
    if (sessionId && deps.sessionBusy ? deps.sessionBusy(id, sessionId) : busy(id)) throw new Error('请先停止当前任务');
  }
  const operations = createSessionOperations({
    acquire: deps.acquire,
    validate(id, sessionId, allowBusy) {
      if (!instances.has(id)) throw new Error('配置已删除');
      if (!allowBusy) requireIdle(id, sessionId);
    },
  });
  const { exclusive: locked, isLocked, isProfileLocked, writeSession, hasProfileOperation } = operations;
  async function save(id) { await saveConversations(); publish(id); }
  function history(id) {
    return rows(id).filter(e => e.archivedAt).sort((a, b) => b.archivedAt.localeCompare(a.archivedAt)).map(e => ({
      ...conversationMetadata(e), ownsNative: ownsNative(e), canCleanWorkspace: e.source !== 'imported' && managedWorkspace(e.cwd),
    }));
  }
  const connecting = new Map();
  async function select(id, sid, connect = false, { restore = true } = {}) {
    const e = get(id, sid);
    if (e.archivedAt) throw new Error('请先从历史恢复会话');
    // The read and connect stages target the same selection. Persist and
    // broadcast only real changes, independently of native CLI attachment.
    if (sessions.get(id) !== sid) {
      conversationState.select(id, sid);
      void Promise.resolve(checkpointConversations()).catch(() => {});
      publish(id);
    }
    if (connect && !restore) await startAcp(instances.get(id));
    if (connect && restore) {
      const key = `${id}:${sid}`;
      if (!connecting.has(key)) {
        const task = locked(id, async () => {
          if (e.archivedAt || !conversations.get(id)?.has(sid)) throw new Error('会话已关闭或删除');
          await startAcp(instances.get(id)); await reconnectSession(id, e);
        }, { allowBusy: true, sessionId: sid });
        connecting.set(key, task);
        void task.finally(() => { if (connecting.get(key) === task) connecting.delete(key); }).catch(() => {});
      }
      await connecting.get(key);
    }
    return e;
  }
  // Explicit imports never acquire ownership through restore or subsequent use.
  // The workspace registry is evidence for sessions created before source tracking.
  function ownsNative(e) {
    return e.source === 'project' || (!e.source && Object.hasOwn(sessionRegistry(), e.sessionId));
  }
  function supports(id, method) {
    return agentSessionCapability(initializations?.get(id), method);
  }
  async function closeRuntime(id, e) {
    if (!e || e.disconnected || !acpProcesses?.has(id) || !supports(id, 'close')) return;
    await rpc(id, 'session/close', { sessionId: e.sessionId });
    e.disconnected = true;
  }
  async function collectNative(id, sid, row) {
    if (!row.nativePending) return;
    try {
      const item = instances.get(id);
      if (item.provider === 'antigravity' && !item.simulation) {
        await closeRuntime(id, conversations.get(id)?.get(sid));
        await deleteAntigravitySession(item, row.nativeSessionId || sid);
      } else {
        await startAcp(item);
        if (!supports(id, 'delete')) throw new Error('当前 CLI 不支持原生会话删除，待后续回收');
        const params = ['ccr', 'claude'].includes(item.provider) && !item.simulation
          ? { sessionId: sid, nativeSessionId: row.nativeSessionId, ccrThreads: row.ccrThreads }
          : { sessionId: row.nativeSessionId || sid };
        await rpc(id, 'session/delete', params);
      }
      row.nativePending = false;
      delete row.nativeError;
    } catch (error) { row.nativeError = error.message; }
    writeJson(file, tombstones);
  }
  function requireNoDurableTasks(id, sid) {
    if (deps.durableTasks?.blocks({ profileId: id, sessionId: sid })) throw new Error('请先结束当前会话的后台任务');
  }
  async function archive(id, sid) {
    return locked(id, async () => {
      const e = get(id, sid);
      if (!e.archivedAt) {
        requireNoDurableTasks(id, sid);
        await closeRuntime(id, e);
        const wasMain = e.mainBot;
        delete e.mainBot;
        e.archivedAt = now(); e.disconnected = true;
        deps.onArchived?.(id, sid);
        if (sessions.get(id) === sid) {
          const visible = row => !row.archivedAt && !row.handoffBackground;
          const all = rows(id), index = all.indexOf(e);
          const next = all.slice(0, index).reverse().find(visible) || all.find(visible);
          if (next) conversationState.select(id, next.sessionId); else conversationState.select(id, null);
        }
        await save(id);
        if (wasMain) deps.onMainChanged?.();
      }
      return { ok: true, sessionId: sessions.get(id) || null, archived: e.sessionId };
    }, { sessionId: sid });
  }
  async function restore(id, sid) {
    return locked(id, async () => {
      const e = get(id, sid);
      delete e.archivedAt;
      conversationState.select(id, sid); await save(id);
      return e;
    }, { sessionId: sid });
  }
  async function keep(id, sid, keep) {
    if (typeof keep !== 'boolean') throw new Error('保留状态无效');
    return locked(id, async () => { const e = get(id, sid); if (!e.archivedAt) throw new Error('仅历史会话可设置保留'); e.keep = keep; await save(id); return { ok: true }; }, { sessionId: sid });
  }
  async function sync(id) {
    return locked(id, async () => {
      const saved = await listSavedSessions(id); let count = 0;
      const known = new Set();
      for (const row of conversations.get(id)?.values() || []) { known.add(row.sessionId); if (row.session?.nativeSessionId) known.add(row.session.nativeSessionId); }
      for (const [sid, row] of Object.entries(tombstones[id] || {})) { known.add(sid); if (row.nativeSessionId) known.add(row.nativeSessionId); }
      for (const e of saved) {
        if (!e.sessionId || known.has(e.sessionId)) continue;
        known.add(e.sessionId);
        conversationState.put(id, {
          sessionId: e.sessionId, source: 'imported', title: e.title || '历史会话', cwd: e.cwd,
          createdAt: e.updatedAt || now(), lastActivityAt: e.updatedAt || now(), archivedAt: now(),
          settings: copySettings(instances.get(id).settings), trustAllTools: copySettings(instances.get(id).settings).trustAllTools,
          disconnected: true, events: [], session: { sessionId: e.sessionId, cwd: e.cwd }, workState: sessionWorkSettings(copySettings(instances.get(id).settings)),
        }); count++;
      }
      await save(id); return count;
    });
  }
  function workspaceReferenced(cwd) {
    const saved = [...conversations.values()].flatMap(entries => [...entries.values()].map(row => row.cwd));
    return deps.durableTasks?.blocks({ cwd }) || projectStorage.isReferenced(cwd, [...saved, ...Object.values(sessionRegistry())]);
  }
  // Only explicit deletion tombstones qualify. Archived and unknown directories
  // are never inferred to be garbage merely because they are not active.
  async function cleanupDeletedWorkspaces() {
    const result = { cleaned: 0, skipped: 0, errors: [] };
    for (const id of instances.keys()) {
      const candidates = Object.entries(tombstones[id] || {}).filter(([, row]) => (row.nativePending || (row.cwd && !row.workspaceCleaned)));
      if (!candidates.length) continue;
      if (busy(id) || hasProfileOperation(id)) { result.skipped += candidates.length; continue; }
      try {
        await locked(id, async () => {
          for (const [sid, row] of candidates) {
            const pendingNative = row.nativePending;
            await collectNative(id, sid, row);
            if (pendingNative && !row.nativePending) result.cleaned++;
            if (row.nativePending) result.errors.push(`${sid}：${row.nativeError}`);
            if (!row.cwd || row.workspaceCleaned) continue;
            if (!managedWorkspace(row.cwd) || workspaceReferenced(row.cwd)) { result.skipped++; continue; }
            try {
              cleanupWorkspace(sid, row.cwd);
              row.workspaceCleaned = true;
              writeJson(file, tombstones);
              result.cleaned++;
            } catch (error) { result.errors.push(`${sid}：${error.message}`); }
          }
        });
      } catch (error) { result.errors.push(`${id}：${error.message}`); }
    }
    return result;
  }
  function cleanupOrphanProjects(grace = 3600000) {
    return projectStorage.cleanupOrphanProjects(workspaceReferenced, grace);
  }
  async function remove(id, sid, options = {}) {
    return locked(id, async () => {
      const e = get(id, sid);
      if (!e.archivedAt) throw new Error('请先关闭会话，再从历史删除');
      requireNoDurableTasks(id, sid);
      if (options.unkept && e.keep) return { skipped: true };
      if (options.automatic && !eligible(e)) return { skipped: true };
      if (options.cleanWorkspace && (e.source === 'imported' || !managedWorkspace(e.cwd))) throw new Error('外部目录禁止删除；管理区域外或路径已改变的目录禁止删除');
      let warning;
      // Commit suppression before removing local data. Late events cannot recreate entries.
      tombstones[id] ||= {};
      tombstones[id][sid] = { deletedAt: now(), cwd: e.source === 'imported' ? undefined : e.cwd, nativeSessionId: e.session?.nativeSessionId, ccrThreads: e.session?.ccrThreads, nativePending: ownsNative(e) };
      writeJson(file, tombstones);
      await collectNative(id, sid, tombstones[id][sid]);
      if (tombstones[id][sid].nativePending) warning = `会话已删除，CLI 资源待回收：${tombstones[id][sid].nativeError}`;
      if (e.session?.nativeSessionId && e.session.nativeSessionId !== sid) tombstones[id][e.session.nativeSessionId] = { deletedAt: now() };
      writeJson(file, tombstones);
      listAttachments(DATA, [...conversations.values()].flatMap(rows => [...rows.values()]), { references: false });
      conversationState.remove(id, sid);
      deps.onRemoved?.(id, sid);
      if (sessions.get(id) === sid) conversationState.select(id, null);
      const registry = sessionRegistry(); delete registry[sid]; saveSessionRegistry(registry);
      await save(id);
      let workspaceCleaned = false;
      if (options.cleanWorkspace) {
        const referenced = workspaceReferenced(e.cwd);
        if (referenced) warning = '会话已删除，目录仍被其他会话使用，已保留文件';
        else {
          try { workspaceCleaned = cleanupWorkspace(sid, e.cwd); }
          catch (error) { warning = `会话已删除，目录清理失败：${error.message}`; }
        }
      }
      if (workspaceCleaned) { tombstones[id][sid].workspaceCleaned = true; writeJson(file, tombstones); }
      return { ok: true, workspaceCleaned, warning };
    }, { sessionId: sid });
  }
  function eligible(e, timestamp = Date.now(), policy = validateRetention(retention())) {
    return policy.enabled && e.archivedAt && !e.keep && Number.isFinite(Date.parse(e.archivedAt)) && timestamp - Date.parse(e.archivedAt) >= policy.days * 86400000;
  }
  function expirationPreview(policy = validateRetention(retention())) {
    let expired = 0;
    const timestamp = Date.now();
    for (const id of instances.keys()) expired += rows(id).filter(e => eligible(e, timestamp, policy)).length;
    return { expired };
  }
  function archivedPreview() {
    let archived = 0;
    for (const id of instances.keys()) archived += rows(id).filter(e => e.archivedAt).length;
    return { archived };
  }
  function unkeptArchivedPreview() {
    let archived = 0, kept = 0;
    for (const id of instances.keys()) for (const entry of rows(id)) {
      if (!entry.archivedAt) continue;
      if (entry.keep) kept++; else archived++;
    }
    return { archived, kept };
  }
  async function clearArchived({ unkept = false } = {}) {
    const result = { ...(unkept ? unkeptArchivedPreview() : archivedPreview()), deleted: 0, skipped: 0, failed: 0, pendingNative: 0, workspaceRetained: 0 };
    for (const id of instances.keys()) {
      const ids = rows(id).filter(e => e.archivedAt && (!unkept || !e.keep)).map(e => e.sessionId);
      if (hasProfileOperation(id)) { result.skipped += ids.length; continue; }
      for (let index = 0; index < ids.length; index++) {
        if (hasProfileOperation(id)) { result.skipped += ids.length - index; break; }
        try {
          const entry = conversations.get(id)?.get(ids[index]);
          // Recheck the keep flag immediately before deletion in case it changed after the preview.
          const current = rows(id).find(item => item.sessionId === ids[index]);
          if (!current?.archivedAt || (unkept && current.keep)) { result.skipped++; continue; }
          const cleanWorkspace = entry?.source !== 'imported' && managedWorkspace(entry?.cwd);
          const outcome = await remove(id, ids[index], { cleanWorkspace, unkept });
          if (outcome.skipped) result.skipped++;
          else {
            result.deleted++;
            if (tombstones[id]?.[ids[index]]?.nativePending) result.pendingNative++;
            if (outcome.warning?.includes('目录仍被其他会话使用')) result.workspaceRetained++;
          }
        } catch {
          result.failed++;
        }
      }
    }
    return result;
  }
  function clearUnkeptArchived() { return clearArchived({ unkept: true }); }
  let cleaning;
  function cleanup() {
    if (cleaning) return cleaning;
    cleaning = (async () => {
      const result = { deleted: 0, skipped: 0, failed: 0 };
      const timestamp = Date.now(), policy = validateRetention(retention());
      for (const id of instances.keys()) for (const e of rows(id)) {
        if (!eligible(e, timestamp, policy)) continue;
        if (hasProfileOperation(id)) { result.skipped++; continue; }
        try {
          const outcome = await remove(id, e.sessionId, { automatic: true });
          result[outcome.skipped ? 'skipped' : 'deleted']++;
        } catch { result.failed++; }
      }
      return result;
    })().finally(() => { cleaning = null; });
    return cleaning;
  }
  // Called after a replacement session is created; transfers save the target first.
  async function retireTransferred(id, e, { keepCwd = false } = {}) {
    tombstones[id] ||= {};
    tombstones[id][e.sessionId] = { deletedAt: now(), cwd: e.source === 'imported' || keepCwd ? undefined : e.cwd, nativeSessionId: e.session?.nativeSessionId, ccrThreads: e.session?.ccrThreads, nativePending: ownsNative(e) };
    writeJson(file, tombstones);
    // Clear and transfer retire a local conversation just like permanent delete:
    // collect an owned CLI session now, and leave the durable tombstone for retry
    // if the CLI is unavailable or deletion fails.
    await collectNative(id, e.sessionId, tombstones[id][e.sessionId]);
    listAttachments(DATA, [...conversations.values()].flatMap(rows => [...rows.values()]), { references: false });
    conversationState.remove(id, e.sessionId);
    // Resource cleanup requires the conversation to have left the catalog,
    // just as it does for permanent deletion from history.
    deps.onRemoved?.(id, e.sessionId);
    if (sessions.get(id) === e.sessionId) conversationState.select(id, null);
    const registry = sessionRegistry(); delete registry[e.sessionId]; saveSessionRegistry(registry);
    await save(id);
    return tombstones[id][e.sessionId].nativePending
      ? { warning: `CLI 会话资源待回收：${tombstones[id][e.sessionId].nativeError}` }
      : {};
  }
  async function commitCleared(id, replacement, members, previousSelection) {
    const registry = sessionRegistry(), removedPaths = new Map();
    const selections = new Map([[id, previousSelection]]);
    const previousTombstones = [];
    const affected = new Set();
    const sid = replacement.sessionId;
    try {
      deps.adoptAttachmentAliases?.(DATA, members.map(([, entry]) => entry));
      for (const [owner, entry] of members) {
        // Suppress re-import of retired native IDs while keeping provider-owned history.
        const profile = tombstones[owner] ||= {};
        for (const key of new Set([entry.sessionId, entry.session?.nativeSessionId].filter(Boolean))) {
          previousTombstones.push([profile, key, profile[key]]);
          profile[key] = { deletedAt: now() };
        }
        affected.add(owner);
        if (!selections.has(owner)) selections.set(owner, sessions.get(owner));
        conversationState.remove(owner, entry.sessionId);
        if (Object.hasOwn(registry, entry.sessionId)) {
          removedPaths.set(entry.sessionId, registry[entry.sessionId]);
          delete registry[entry.sessionId];
        }
      }
      if (previousSelection && !members.some(([owner, entry]) => owner === id && entry.sessionId === previousSelection)) {
        conversationState.select(id, previousSelection);
      }
      registry[sid] = replacement.cwd;
      writeJson(file, tombstones);
      saveSessionRegistry(registry);
      await saveConversations();
    } catch (error) {
      conversationState.remove(id, sid);
      for (const [owner, entry] of members) conversationState.put(owner, entry);
      for (const [owner, selection] of selections) {
        const current = sessions.get(owner);
        if (!current || current === sid) conversationState.select(owner, selection);
      }
      for (const [profile, key, prior] of previousTombstones.reverse()) {
        if (prior) profile[key] = prior; else delete profile[key];
      }
      const currentRegistry = sessionRegistry();
      delete currentRegistry[sid];
      for (const [oldId, cwd] of removedPaths) currentRegistry[oldId] = cwd;
      try {
        writeJson(file, tombstones);
        saveSessionRegistry(currentRegistry);
        await saveConversations();
      } catch (rollbackError) { console.error('无法保存清空前的会话状态:', rollbackError.message); }
      throw error;
    }
    for (const [owner, entry] of members) {
      try { deps.onRemoved?.(owner, entry.sessionId); }
      catch (error) { console.error('无法回收清空后的会话资源:', error.message); }
      if (!acpProcesses?.get(owner)?.listBackgroundTasks?.(entry.sessionId)?.length) {
        void closeRuntime(owner, entry).catch(error => console.error('无法关闭已清空的 CLI 会话:', error.message));
      }
    }
    if (members.some(([, entry]) => entry.mainBot)) deps.onMainChanged?.();
    return () => { for (const owner of affected) publish(owner); };
  }
  function forgetProfile(id) { if (tombstones[id]) { delete tombstones[id]; writeJson(file, tombstones); } }
  return { sessionBusy: deps.sessionBusy || busy, commitCleared, requireIdle, requireNoDurableTasks, retireTransferred, closeRuntime, cleanupDeletedWorkspaces, cleanupOrphanProjects, history, select, archive, restore, keep, sync, remove, cleanup, expirationPreview, archivedPreview, unkeptArchivedPreview, clearArchived, clearUnkeptArchived, forgetProfile, exclusive: locked, isLocked, isProfileLocked, writeSession };
}
