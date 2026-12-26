// A handed-off conversation still answers for the background work its earlier branches started.
// Build once per snapshot. A long-lived index would go stale on handoff or clear.
export function backgroundGroups(conversations) {
  const groups = new Map();
  for (const rows of conversations.values()) for (const row of rows.values()) {
    if (!row.handoffGroup || !row.backgroundTaskOrigins?.length) continue;
    if (!groups.has(row.handoffGroup)) groups.set(row.handoffGroup, []);
    groups.get(row.handoffGroup).push(...row.backgroundTaskOrigins);
  }
  return groups;
}

export function backgroundTaskOwners(conversations, profileId, sessionId, groups) {
  const entry = conversations.get(profileId)?.get(sessionId);
  const origins = entry?.handoffGroup
    ? (groups ?? backgroundGroups(conversations)).get(entry.handoffGroup)
    : entry?.backgroundTaskOrigins;
  const owners = new Map();
  for (const owner of [{ profileId, sessionId }, ...(origins || [])]) owners.set(`${owner.profileId}:${owner.sessionId}`, owner);
  return owners;
}

export function listBackgroundTasks({ conversations, acpProcesses, durableTasks }, id, sessionId, { activeOnly = false, groups } = {}) {
  const owners = backgroundTaskOwners(conversations, id, sessionId, groups);
  return Array.from(owners.values()).flatMap(owner => [
    ...(acpProcesses?.get(owner.profileId)?.listBackgroundTasks?.(owner.sessionId) || [])
      .map(task => owner.profileId === id && owner.sessionId === sessionId ? task : { ...task, owner }),
    ...(durableTasks?.list(owner.profileId, owner.sessionId, { activeOnly }) || []),
  ]);
}

// Handoffs can expose the same CLI task id from multiple original sessions.
export function stoppableBackground(tasks) {
  const unique = new Map();
  for (const task of tasks) {
    const id = task.toolCallId;
    if (typeof id !== 'string' || !id) continue;
    unique.set(id, unique.has(id) || task.status === 'stopping' ? undefined : task);
  }
  return unique;
}

// Which conversations have background work in progress, for every session tab at once.
export function createBackgroundActivity({ conversations, acpProcesses, durableTasks, subscribed, publish, intervalMs = 1500 }) {
  function list() {
    const known = new Map(), groups = backgroundGroups(conversations), active = [];
    const working = ({ profileId, sessionId }) => {
      const key = `${profileId}:${sessionId}`;
      if (!known.has(key)) {
        known.set(key, Boolean(acpProcesses.get(profileId)?.listBackgroundTasks?.(sessionId)?.length
          || durableTasks?.isActive(profileId, sessionId)));
      }
      return known.get(key);
    };
    for (const [profileId, rows] of conversations) for (const [sessionId, row] of rows) {
      if (row.archivedAt) continue;
      if ([...backgroundTaskOwners(conversations, profileId, sessionId, groups).values()].some(working)) {
        active.push({ profileId, sessionId });
      }
    }
    return active;
  }

  // A detached worker finishes without telling Fox, so its state has to be observed.
  let published;
  const timer = setInterval(() => {
    if (!subscribed()) { published = undefined; return; }
    const active = list(), signature = JSON.stringify(active);
    if (signature === published) return;
    published = signature;
    publish(active);
  }, intervalMs);
  timer.unref();
  return { list, dispose: () => clearInterval(timer) };
}
