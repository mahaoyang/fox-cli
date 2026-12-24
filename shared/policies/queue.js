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
  // Keep concurrent additions (especially automatic compaction) in their
  // server slots. Only an explicit drag may change the shared rows' order.
  const existing = new Set(current.map(entry => entry.id));
  const shared = id => existing.has(id) && next.has(id) && merged.has(id);
  const order = [...next.keys()].filter(shared);
  const baseline = [...before.keys()].filter(shared);
  const moved = order.filter(id => before.has(id)).some((id, index) => id !== baseline[index]);
  const insertions = new Map();
  let additions = [];
  for (const id of next.keys()) {
    if (!merged.has(id)) continue;
    if (!existing.has(id)) additions.push(merged.get(id));
    else { insertions.set(id, additions); additions = []; }
  }
  const result = [];
  let index = 0;
  for (const id of existing) {
    if (!merged.has(id)) continue;
    const key = moved && shared(id) ? order[index++] : id;
    result.push(...(insertions.get(key) || []), merged.get(key));
  }
  return result.concat(additions);
}

// A merged prompt retains every original ID until the provider settles it.
export function queueCommandIds(command) {
  return command ? command.batchIds || [command.id] : [];
}

export function reservedQueueIds(work) {
  return [work?.queueRunning, work?.queueSteering].flatMap(queueCommandIds);
}

export function canJoinPrompt(command) {
  return command.kind !== 'compact' && !command.text.trimStart().startsWith('/');
}

// Unchanged rows travel by ID. Comparing placeholders in mergeQueue keeps
// a concurrent edit or removal on the server, including during a reorder.
export function queueDelta(base, desired) {
  const previous = new Map(base.map(entry => [entry.id, entry]));
  return {
    base: [...previous.keys()],
    order: desired.map(entry => entry.id),
    changes: desired.filter(entry => JSON.stringify(entry) !== JSON.stringify(previous.get(entry.id))),
  };
}
