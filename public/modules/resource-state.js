import { mergeQueue } from '../../shared/policies/queue.js';
// Durable work belongs to profiles/sessions, never to a browser preference.
export function createResourceState({ instances, report, settled = () => {} }) {
  const records = new Map();
  const pending = new Map();
  const inFlight = new Set();
  const incoming = new Map();
  let timer;
  let writes = Promise.resolve();
  function hydrate() {
    for (const profile of instances()) {
      const entries = [[`${profile.id}:@new`, profile.workState], ...(profile.conversations || []).map(s => [`${profile.id}:${s.sessionId}`, s.workState])];
      for (const [key, value] of entries) if (!pending.has(key) && !inFlight.has(key)) accept(key, value || {});
    }
  }
  function accept(key, value) {
    if (inFlight.has(key)) {
      if ((value.revision || 0) >= (incoming.get(key)?.revision || 0)) incoming.set(key, value);
      return;
    }
    if ((value.revision || 0) < (get(key).revision || 0)) return;
    const patch = pending.get(key);
    if (patch?.queue) {
      patch.queue = mergeQueue(patch.queueBase, patch.queue, value.queue, value.queueConsumed);
      patch.queueBase = value.queue || [];
    }
    records.set(key, { ...value, ...patch });
  }
  function get(key) { return records.get(key) || {}; }
  function flush() {
    writes = writes.then(sendPending);
    return writes;
  }
  async function sendPending() {
    clearTimeout(timer);
    const batch = [...pending]; pending.clear();
    await Promise.all(batch.map(async ([key, value]) => {
      inFlight.add(key);
      const split = key.indexOf(':');
      try {
        const res = await fetch(`/api/instances/${key.slice(0, split)}/work-state`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: key.slice(split + 1), value }), keepalive: JSON.stringify(value).length < 30000 });
        if (res.status === 409) {
          // A session reconnect/structural operation temporarily fences storage.
          // Keep the latest local edits and retry after that operation releases it.
          if (records.has(key)) {
            pending.set(key, { ...value, ...pending.get(key) });
            clearTimeout(timer); timer = setTimeout(flush, 500);
          }
          return;
        }
        if (!res.ok && res.status !== 404) {
          const detail = res.json ? await res.json().catch(() => ({})) : {};
          throw new Error(`保存会话状态失败${detail.error ? `：${detail.error}` : `（HTTP ${res.status}）`}`);
        }
        settled(key);
        if (res.ok && res.json) {
          const result = await res.json();
          if (result.workState && records.has(key)) {
            inFlight.delete(key);
            accept(key, result.workState);
          }
        }
      } catch (error) { if (records.has(key)) pending.set(key, { ...value, ...pending.get(key) }); report(error.message, key); } finally {
        inFlight.delete(key);
        const value = incoming.get(key); incoming.delete(key);
        if (value && records.has(key)) accept(key, value);
      }
    }));
    return pending.size === 0;
  }
  function set(key, patch) {
    if (!key) return;
    const previous = get(key), queued = pending.get(key);
    const value = { ...previous, ...patch };
    const update = { ...queued, ...patch };
    if (Array.isArray(patch.queue)) update.queueBase = queued?.queueBase || previous.queue || [];
    records.set(key, value); pending.set(key, update);
    clearTimeout(timer); timer = setTimeout(flush, 200);
  }
  function remove(profileId, sessionId) {
    for (const key of records.keys()) if (sessionId ? key === `${profileId}:${sessionId}` : key.startsWith(`${profileId}:`)) { records.delete(key); pending.delete(key); incoming.delete(key); }
  }
  window.addEventListener('online', () => { void flush(); });
  window.addEventListener('pagehide', () => { void flush(); });
  return { hydrate, accept, get, set, remove, records, flush };
}

// Import only existing resource IDs. Server data wins; removed resources stay removed.
export async function migrateLegacyWork(resources) {
  try {
    let legacy;
    try { legacy = JSON.parse(localStorage.getItem('fox-chat-work-v1') || '{}'); } catch { legacy = {}; }
    for (const [key, current] of resources.records) {
      const patch = {};
      if (current.draft === undefined && typeof legacy.drafts?.[key] === 'string') patch.draft = legacy.drafts[key];
      if (current.queue === undefined && Array.isArray(legacy.queues?.[key])) patch.queue = legacy.queues[key].filter(entry => entry && typeof entry.id === 'string' && typeof entry.text === 'string').map(({ editing, ...entry }) => entry);
      if (current.compactionBlocked === undefined && localStorage.getItem(`fox-compaction:${key}`) === 'blocked') patch.compactionBlocked = true;
      if (Object.keys(patch).length) resources.set(key, patch);
    }
    if (!await resources.flush()) return;
    // Global compression settings had no reliable owner: use the new per-session defaults.
    for (const key of Object.keys(localStorage)) if (key === 'fox-chat-work-v1' || key === 'fox-auto-compact' || key === 'fox-compact-threshold' || key.startsWith('fox-compaction:') || key.startsWith('fox-switch:proxy')) localStorage.removeItem(key);
  } catch { /* Browser storage can be unavailable; server persistence still works. */ }
}
