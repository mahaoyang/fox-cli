import { readLegacyMountContexts } from './legacy-session-mounts.mjs';

const record = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const validKey = key => /^[a-z][a-z0-9-]{0,63}$/.test(key);

function toolIds(values) {
  if (!Array.isArray(values)) return [];
  const ids = new Set();
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const id = value.trim().slice(0, 256);
    if (id) ids.add(id);
    if (ids.size >= 100) break;
  }
  return [...ids];
}

function mergeContexts(target, source, normalize) {
  for (const [id, value] of Object.entries(record(source))) {
    if (!validKey(id)) continue;
    const context = normalize(id, value);
    if (context) {
      if (Object.hasOwn(target, id) || Object.keys(target).length < 32) target[id] = context;
    } else {
      delete target[id];
    }
  }
}

const contextFields = value => Object.entries(record(value))
  .filter(([key]) => /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key));
const textFields = fields => fields.filter(([, value]) => typeof value === 'string')
  .slice(0, 16)
  .map(([key, value]) => [key, value.trim().slice(0, 256)]);

// Preserve bounded lists of flat records even when the owning component is disabled.
function contextRecord(_id, value) {
  const fields = contextFields(value);
  const entries = textFields(fields);
  for (const [key, items] of fields.filter(([, value]) => Array.isArray(value)).slice(0, 4)) {
    entries.push([key, items.slice(0, 32).map(item => Object.fromEntries(textFields(contextFields(item))))]);
  }
  return entries.length ? Object.fromEntries(entries) : null;
}

export function readMounts(raw) {
  const value = record(raw);
  const legacy = readLegacyMountContexts(value);
  const contexts = {};
  mergeContexts(contexts, legacy.contexts, contextRecord);
  mergeContexts(contexts, value.contexts, contextRecord);
  const injectedContexts = Object.fromEntries(
    Object.entries({ ...legacy.injectedContexts, ...record(value.injectedContexts) })
      .filter(([id, signature]) => validKey(id) && typeof signature === 'string' && signature.length > 0)
      .slice(0, 32)
      .map(([id, signature]) => [id, signature.slice(0, 1024)]),
  );
  const injectedToolIndex = typeof value.injectedToolIndex === 'string' ? value.injectedToolIndex.slice(0, 64) : '';
  const refresh = record(value.pendingRefresh);
  const legacyRefresh = value.refreshAfterCompaction === true;
  const refreshContexts = legacyRefresh ? Object.keys(injectedContexts) : toolIds(refresh.contexts).filter(id => Object.hasOwn(injectedContexts, id));
  const refreshTools = legacyRefresh || refresh.tools === true;
  return {
    selectedTools: toolIds(value.selectedTools), contexts, injectedTools: toolIds(value.injectedTools), injectedContexts, injectedToolIndex,
    ...(refreshTools || refreshContexts.length ? { pendingRefresh: { tools: refreshTools, contexts: refreshContexts } } : {}),
  };
}

export function normalizeMountsPatch(raw, existing, adapters = new Map()) {
  const next = readMounts(existing);
  const patch = record(raw);
  if (Array.isArray(patch.selectedTools)) next.selectedTools = toolIds(patch.selectedTools);
  const { contexts: legacyContexts } = readLegacyMountContexts(patch);
  // Only registered components can change a context via a client patch.
  const contexts = { ...legacyContexts, ...record(patch.contexts) };
  for (const [id, adapter] of adapters) {
    if (!Object.hasOwn(contexts, id)) continue;
    mergeContexts(next.contexts, { [id]: contexts[id] }, (key, value) =>
      contextRecord(key, adapter.normalize(value)));
  }
  return next;
}

export function resetInjectedMounts(mounts) {
  if (!mounts || typeof mounts !== 'object') return null;
  const reset = readMounts(mounts);
  if (!Array.isArray(mounts.selectedTools) && !Object.keys(reset.contexts).length) return null;
  delete reset.pendingRefresh;
  return { ...reset, injectedTools: [], injectedContexts: {}, injectedToolIndex: '' };
}

// Refresh each delivered part independently and discard any in-flight older delivery commit.
export function requestMountRefresh(entry) {
  if (!entry?.workState?.mounts) return;
  const mounts = readMounts(entry.workState.mounts);
  entry.workState.mounts = { ...mounts, pendingRefresh: { tools: true, contexts: Object.keys(mounts.injectedContexts) } };
  entry._mountsResetEpoch = (entry._mountsResetEpoch || 0) + 1;
}

export function switchMountDelivery(entry, previousClient, previousThread, client, thread) {
  const work = entry.workState;
  if (!work?.mounts) return;
  const current = readMounts(work.mounts);
  const delivery = (mounts = {}) => {
    const { injectedTools, injectedContexts, injectedToolIndex } = readMounts(mounts);
    return { injectedTools, injectedContexts, injectedToolIndex };
  };
  const key = (kind, id) => JSON.stringify([kind, id || '']);
  const saved = new Map(Object.entries(record(work.mountDeliveryByThread)));
  const former = key(previousClient, previousThread);
  saved.delete(former);
  saved.set(former, delivery(current));
  const next = key(client, thread);
  work.mounts = { ...current, ...delivery(saved.get(next)) };
  saved.delete(next);
  work.mountDeliveryByThread = Object.fromEntries([...saved].slice(-4));
  requestMountRefresh(entry);
}

export function reconcileMountDelivery(entry, previous, next) {
  const clientOf = session => session?.executionClient || (session?.nativeSessionId
    ? Object.entries(record(session.ccrThreads)).find(([, id]) => id === session.nativeSessionId)?.[0]
    : undefined);
  const former = clientOf(previous), current = clientOf(next);
  if (!(former || current)) return;
  if (former === current && previous?.nativeSessionId === next.nativeSessionId) return;
  switchMountDelivery(entry, former, previous?.nativeSessionId, current, next.nativeSessionId);
}

// History marks the first successful exchange under a new context, on that user
// message. Switching without a completed exchange leaves nothing behind.
const contextNotes = events => (events || []).flatMap(packet => (packet.update || packet)._meta?.foxContextNotes || []);

export function lastContextKey(events = [], contextId) {
  for (let i = events.length - 1; i >= 0; i--) {
    const packet = events[i];
    if (packet.historyOnly) continue;
    const note = (packet.update || packet)._meta?.foxContextNotes?.findLast(value => value.contextId === contextId);
    if (note) return note.key || '';
  }
  return '';
}

export function contextTrail(events) {
  return contextNotes(events).map(note => note.text);
}
