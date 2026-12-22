// Deleted content lives only as long as an undo/redo snapshot references its ID.
// The history owner controls capacity; this module owns neither storage nor focus.
export function createAnnotationRetention() {
  const scopes = new Map();

  function retain(key, ids) {
    if (!ids.length) {
      scopes.delete(key);
      return;
    }
    const scope = scopes.get(key) || { references: new Set(), removed: new Map() };
    scope.references = new Set(ids);
    for (const id of scope.removed.keys()) {
      if (!scope.references.has(id)) scope.removed.delete(id);
    }
    scopes.set(key, scope);
  }

  function reconcile(key, previous, next) {
    const scope = scopes.get(key);
    if (!scope) return;
    const active = new Set(next.map(item => item.id));
    for (const item of previous) {
      if (!active.has(item.id) && scope.references.has(item.id)) {
        scope.removed.set(item.id, structuredClone(item));
      }
    }
    // Active content supersedes the cached version after restoration or editing.
    for (const id of active) scope.removed.delete(id);
  }

  function resolve(key, ids, active) {
    const current = new Map(active.map(item => [item.id, item]));
    const removed = scopes.get(key)?.removed;
    return ids.map(id => structuredClone(current.get(id) || removed?.get(id) || { id, instruction: '' }));
  }

  return { retain, reconcile, resolve };
}
