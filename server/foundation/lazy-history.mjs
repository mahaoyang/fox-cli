// Cache mechanics only. Loading, normalization and persistence are injected.
export function createLazyHistory({ load, normalize = value => value, changed, canEvict = () => true, contains = () => true, maxIdle = 8 }) {
  const records = new WeakMap(), resident = new Map();
  function touch(record) { resident.delete(record); resident.set(record, true); }
  function evict() {
    const idle = [];
    for (const record of resident.keys()) {
      if (!contains(record.id, record.entry)) { resident.delete(record); continue; }
      if (!record.dirty && canEvict(record.id, record.entry)) idle.push(record);
    }
    for (const record of idle.slice(0, Math.max(0, idle.length - maxIdle))) {
      record.data = undefined; resident.delete(record);
    }
  }
  function attach(id, entry, persisted = false) {
    if (records.has(entry)) return;
    const record = { id, entry, data: persisted ? undefined : normalize(entry.events || []), dirty: !persisted, revision: 0 };
    records.set(entry, record);
    if (!persisted) touch(record);
    Object.defineProperty(entry, 'events', {
      configurable: true, enumerable: true,
      get() {
        const missing = record.data === undefined;
        if (missing) record.data = normalize(load(id, entry));
        const value = record.data;
        touch(record);
        if (missing) evict();
        return value;
      },
      set(value) {
        record.data = value; record.dirty = true; record.revision++;
        touch(record); changed();
      },
    });
  }
  function capture(entry) {
    const record = records.get(entry);
    return { dirty: record.dirty, revision: record.revision, events: record.data };
  }
  function acknowledge(entry, revision) {
    const record = records.get(entry);
    if (record?.revision === revision) record.dirty = false;
  }
  return { attach, capture, acknowledge, evict, dispose: () => resident.clear() };
}
