import { readMap } from '../../foundation/read-map.mjs';

// Collection structure has one owner. Business operations retain their existing
// entry references; inserts, selection and removals go through this catalog.
export function createConversationState({ conversations = new Map(), sessions = new Map() } = {}) {
  const views = new Map();
  function ensure(id) {
    if (!conversations.has(id)) conversations.set(id, new Map());
    if (!views.has(id)) views.set(id, readMap(conversations.get(id)));
    return conversations.get(id);
  }
  for (const id of conversations.keys()) ensure(id);
  function put(id, entry) { ensure(id).set(entry.sessionId, entry); return entry; }
  function restore(id, entries, active) {
    const rows = ensure(id); rows.clear();
    for (const entry of entries) rows.set(entry.sessionId, entry);
    select(id, active);
  }
  function select(id, sid) { if (sid) sessions.set(id, sid); else sessions.delete(id); }
  function remove(id, sid) {
    conversations.get(id)?.delete(sid);
    if (sessions.get(id) === sid) sessions.delete(id);
  }
  function forget(id) { conversations.delete(id); views.delete(id); sessions.delete(id); }
  return { conversations: readMap(views), sessions: readMap(sessions), put, restore, select, remove, forget };
}

export function createProfileState(initial = []) {
  const instances = new Map(initial.map(item => [item.id, item]));
  return {
    instances: readMap(instances),
    put(item) { instances.set(item.id, item); },
    remove(id) { instances.delete(id); },
    reorder(ids) {
      const visible = [...instances.values()].filter(item => !item.archived);
      const visibleIds = new Set(visible.map(item => item.id));
      if (!Array.isArray(ids) || ids.length !== visible.length || new Set(ids).size !== ids.length || ids.some(id => !visibleIds.has(id))) throw new Error('配置排序数据无效');
      const order = new Map(ids.map((id, index) => [id, index]));
      const sorted = [...instances.values()].sort((a, b) => Number(Boolean(a.archived)) - Number(Boolean(b.archived)) || (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
      instances.clear(); for (const item of sorted) instances.set(item.id, item);
    },
  };
}
