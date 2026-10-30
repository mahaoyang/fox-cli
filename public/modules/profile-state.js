// Refresh metadata without replacing objects held by event streams/tasks, or
// accepting a server-side active tab over a newer local navigation decision.
export function reconcileProfiles(current, incoming) {
  const existing = new Map(current.map(item => [item.id, item]));
  return incoming.map(snapshot => {
    const item = existing.get(snapshot.id);
    if (!item) return snapshot;
    const { sessionId, ...metadata } = snapshot;
    Object.assign(item, metadata);
    return item;
  });
}
