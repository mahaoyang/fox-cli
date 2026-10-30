// Apply a client's change relative to its base, preserving concurrent additions.
// Consumed IDs prevent stale saves or delayed edits from replaying dispatched work.
export function mergeQueue(base = [], desired = [], current = [], consumed = []) {
  const before = new Map(base.map(entry => [entry.id, entry]));
  const next = new Map(desired.map(entry => [entry.id, entry]));
  const retired = new Set(consumed);
  const merged = new Map(current.filter(entry => !retired.has(entry.id)).map(entry => [entry.id, entry]));
  for (const id of before.keys()) if (!next.has(id)) merged.delete(id);
  for (const [id, entry] of next) {
    if (retired.has(id)) continue;
    if (!before.has(id) || JSON.stringify(before.get(id)) !== JSON.stringify(entry)) merged.set(id, entry);
  }
  const ordered = desired.map(entry => merged.get(entry.id)).filter(Boolean);
  const seen = new Set(ordered.map(entry => entry.id));
  return [...ordered, ...[...merged.values()].filter(entry => !seen.has(entry.id))];
}
