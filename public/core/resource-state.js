import { mergeQueue, queueDelta, reservedQueueIds } from '../../shared/policies/queue.js';
import { WORK_BODY_BYTES, workLimitError } from '../../shared/contracts/work-state.js';

// Durable work belongs to profiles/sessions. Only linked drafts share a write lane.
export function createResourceState({ instances, report, settled = () => {}, reconciled = () => {}, timeout = 15_000 }) {
  const records = new Map(), pending = new Map(), inFlight = new Map(), incoming = new Map();
  const groups = new Map(), writes = new Map(), timers = new Map(), failures = new Map();
  const uncertain = new Set();
  function hydrate() {
    groups.clear();
    for (const profile of instances()) {
      const entries = [[`${profile.id}:@new`, profile.workState], ...(profile.conversations || []).map(s => [`${profile.id}:${s.sessionId}`, s.workState, s.handoffGroup])];
      for (const [key, value, group] of entries) {
        if (group) groups.set(key, group);
        if (!pending.has(key) && !inFlight.has(key)) accept(key, value || {});
      }
    }
  }
  function accept(key, value, group) {
    if (group) groups.set(key, group);
    if (inFlight.has(key)) {
      if ((value.revision || 0) >= (incoming.get(key)?.revision || 0)) incoming.set(key, value);
      return;
    }
    if ((value.revision || 0) < (get(key).revision || 0)) return;
    const patch = pending.get(key);
    if (patch?.queue) {
      patch.queue = mergeQueue(patch.queueBase, patch.queue, value.queue, [...(value.queueConsumed || []), ...reservedQueueIds(value)]);
      patch.queueBase = value.queue || [];
    }
    const { queueBase, ...local } = patch || {};
    records.set(key, { ...value, ...local });
  }
  function get(key) { return records.get(key) || {}; }
  const laneFor = key => groups.has(key) ? `group:${groups.get(key)}` : `session:${key}`;
  function schedule(key, delay) {
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => { void flush(key); }, delay));
  }
  function flush(key) {
    if (!key) {
      const lanes = new Set([...writes.keys(), ...Array.from(pending.keys(), laneFor)]);
      return Promise.all([...lanes].map(flushLane)).then(results => results.every(Boolean));
    }
    return flushLane(laneFor(key));
  }
  function flushLane(lane) {
    const next = (writes.get(lane) || Promise.resolve()).then(async () => {
      for (const key of [...pending.keys()]) {
        if (laneFor(key) !== lane) continue;
        clearTimeout(timers.get(key)); timers.delete(key);
        if (!await sendPending(key)) return false;
      }
      return ![...pending.keys()].some(key => laneFor(key) === lane);
    });
    writes.set(lane, next);
    const clear = () => { if (writes.get(lane) === next) writes.delete(lane); };
    next.then(clear, clear);
    return next;
  }
  async function read(key) {
    const split = key.indexOf(':');
    const url = `/api/instances/${key.slice(0, split)}/work-state?sessionId=${encodeURIComponent(key.slice(split + 1))}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
    if (!res.ok) throw new Error(`读取会话状态失败（HTTP ${res.status}）`);
    return (await res.json()).workState;
  }
  async function sendPending(key) {
    if (uncertain.has(key)) {
      try {
        const state = await read(key);
        if (!pending.has(key)) return true;
        const patch = pending.get(key);
        accept(key, state);
        uncertain.delete(key);
        if (Object.keys(patch).every(field => field === 'queueBase' || JSON.stringify(patch[field]) === JSON.stringify(state[field]))) {
          pending.delete(key);
          failures.delete(key);
          settled(key);
          reconciled(key);
          return true;
        }
      } catch (error) {
        if (records.has(key)) report(error.message, key);
        return false;
      }
    }
    const value = pending.get(key);
    if (!value) return true;
    pending.delete(key);
    inFlight.set(key, value);
    failures.delete(key);
    const current = () => inFlight.get(key) === value;
    const split = key.indexOf(':');
    try {
      const { queue, queueBase, ...patch } = value;
      if (queue) patch.queueDelta = queueDelta(queueBase, queue);
      const body = JSON.stringify({ sessionId: key.slice(split + 1), value: patch });
      const bytes = new TextEncoder().encode(body).length;
      const limit = workLimitError(value) || (bytes > WORK_BODY_BYTES && '保存内容过大，请分批提交');
      if (limit) throw Object.assign(new Error(limit), { status: 413 });
      const res = await fetch(`/api/instances/${key.slice(0, split)}/work-state`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body,
        keepalive: bytes < 30000, signal: AbortSignal.timeout(timeout),
      });
      if (!res.ok) {
        const detail = res.json ? await res.json().catch(() => ({})) : {};
        throw Object.assign(new Error(`保存会话状态失败${detail.error ? `：${detail.error}` : `（HTTP ${res.status}）`}`), { status: res.status });
      }
      const result = await res.json?.();
      if (!current()) return true;
      if (result?.workState) accept(key, result.workState);
      settled(key);
      return true;
    } catch (error) {
      if (!current()) return true;
      const retry = { ...value, ...pending.get(key) };
      if (value.queueBase) retry.queueBase = value.queueBase;
      pending.set(key, retry);
      failures.set(key, error);
      if (error.status === 409) schedule(key, 500);
      else {
        if (error.name === 'TimeoutError') {
          uncertain.add(key);
          schedule(key, 500);
        }
        report(error.name === 'TimeoutError' ? '保存超时，正在核对会话状态' : error.message, key);
      }
      return false;
    } finally {
      if (current()) {
        inFlight.delete(key);
        const latest = incoming.get(key); incoming.delete(key);
        if (latest) {
          const previous = get(key);
          accept(key, latest);
          const next = get(key);
          if (previous.draft !== next.draft || JSON.stringify(previous.queue) !== JSON.stringify(next.queue)) reconciled(key);
        }
      }
    }
  }
  function set(key, patch) {
    if (!key) return;
    const previous = get(key), queued = pending.get(key);
    const value = { ...previous, ...patch };
    const update = { ...queued, ...patch };
    if (Array.isArray(patch.queue)) update.queueBase = queued?.queueBase || previous.queue || [];
    // Last edit wins across repeated visits to branches of a shared draft.
    if (groups.has(key) && ('draft' in patch || 'annotations' in patch)) pending.delete(key);
    records.set(key, value); pending.set(key, update);
    schedule(key, 200);
  }
  function remove(profileId, sessionId) {
    for (const key of records.keys()) if (sessionId ? key === `${profileId}:${sessionId}` : key.startsWith(`${profileId}:`)) {
      clearTimeout(timers.get(key));
      for (const map of [records, pending, incoming, inFlight, groups, timers, failures, uncertain]) map.delete(key);
    }
  }
  window.addEventListener('online', () => { void flush(); });
  window.addEventListener('pagehide', () => { void flush(); });
  return { hydrate, accept, get, set, remove, records, flush, read, failure: key => failures.get(key) };
}
