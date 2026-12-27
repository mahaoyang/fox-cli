import { withMetadataLocks } from './metadata-locks.mjs';
import { randomUUID } from 'node:crypto';
import { ApplicationError } from '../../../shared/contracts/errors.js';
import { linkedSessionMembers } from '../../domain/conversation-draft.mjs';
import { planTags, managesTag } from '../../domain/session-tags.mjs';

// Catalog and memberships share the conversation checkpoint, including archived branches.
export function createSessionTags({ conversations, instances, lifecycle, catalog, saveConversations, publish }) {
  let tail = Promise.resolve();
  function snapshot() {
    const assignments = [], counts = new Map();
    for (const [profileId, rows] of conversations) for (const entry of rows.values()) {
      const { sessionId, tagIds = [], handoffGroup } = entry;
      if (!entry.archivedAt && !instances.get(profileId)?.archived) assignments.push({ profileId, sessionId, tagIds });
      for (const id of tagIds) {
        if (!counts.has(id)) counts.set(id, new Set());
        counts.get(id).add(handoffGroup || entry);
      }
    }
    return { revision: catalog.revision, tags: catalog.tags.map(tag => ({ ...tag, count: counts.get(tag.id)?.size || 0 })), assignments };
  }
  let pending;
  function names(entry) {
    // Expert summaries are synchronous. Hide uncommitted values until SQLite acknowledges them.
    const ids = pending?.previous.has(entry) ? pending.previous.get(entry) : entry.tagIds;
    const tags = pending?.before.tags ?? catalog.tags;
    return (ids || []).map(id => tags.find(tag => tag.id === id)?.name).filter(Boolean);
  }
  async function write(input, resolve, check) {
    const plan = planTags(catalog, input, randomUUID);
    const targets = new Map();
    if (managesTag(input.action)) {
      if (input.action !== 'tagRename') for (const [id, rows] of conversations) for (const entry of rows.values()) {
        if (entry.tagIds?.includes(plan.id)) targets.set(entry, id);
      }
    } else {
      const selected = resolve();
      if (!selected.length && input.action !== 'tagCreate') throw new ApplicationError('请指定会话');
      for (const { profileId, sessionId } of selected) {
        const entry = conversations.get(profileId)?.get(sessionId);
        if (!entry || entry.archivedAt || entry.handoffBackground || !instances.has(profileId) || instances.get(profileId).archived) throw new ApplicationError('会话已变化，请重新选择');
        targets.set(entry, profileId);
        for (const [id, member] of linkedSessionMembers(conversations, entry.handoffGroup)) targets.set(member, id);
      }
    }
    const commit = async () => {
      check();
      const previous = new Map(), before = { ...catalog };
      for (const [entry, profileId] of targets) {
        if (conversations.get(profileId)?.get(entry.sessionId) !== entry) throw new ApplicationError('会话已变化，请重新选择');
        previous.set(entry, entry.tagIds);
      }
      const changes = new Map();
      for (const entry of targets.keys()) {
        const next = plan.apply(entry.tagIds);
        if (next !== entry.tagIds && (next.length || entry.tagIds?.length)) changes.set(entry, next);
      }
      if (!changes.size && plan.tags === catalog.tags) return { ...snapshot(), tagId: plan.id };
      pending = { previous, before };
      for (const [entry, ids] of changes) entry.tagIds = ids;
      catalog.tags = plan.tags;
      catalog.revision++;
      try { await saveConversations(); }
      catch (error) {
        Object.assign(catalog, before);
        for (const [entry, ids] of previous) entry.tagIds = ids;
        throw error;
      } finally { pending = undefined; }
      const state = snapshot();
      if (input.action === 'tagMerge') state.merged = { from: plan.id, to: input.targetId };
      publish(state);
      return { ...state, tagId: plan.id };
    };
    const locks = Array.from(targets, ([entry, profileId]) => ({ profileId, sessionId: entry.sessionId }));
    return withMetadataLocks(lifecycle, locks, commit);
  }
  function execute(input, resolve = () => input?.profileId || input?.sessionId ? [input] : [], check = () => {}) {
    const result = tail.then(() => {
      check();
      return input?.action === 'tags' ? snapshot() : write(input || {}, resolve, check);
    });
    tail = result.catch(() => {});
    return result;
  }
  return { snapshot, names, execute };
}
