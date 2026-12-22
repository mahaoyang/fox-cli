// A handed-off conversation still answers for the background work its earlier branches started.
function originsOf(rows) {
  return rows.flatMap(row => row?.backgroundTaskOrigins || []);
}

export function backgroundTaskOwners(conversations, profileId, sessionId) {
  const entry = conversations.get(profileId)?.get(sessionId);
  const branches = entry?.handoffGroup
    ? [...conversations.values()].flatMap(rows => [...rows.values()].filter(row => row.handoffGroup === entry.handoffGroup))
    : [entry];
  const owners = new Map();
  for (const owner of [{ profileId, sessionId }, ...originsOf(branches)]) owners.set(`${owner.profileId}:${owner.sessionId}`, owner);
  return owners;
}

// Which conversations have background work in progress, for every session tab at once.
export function createBackgroundActivity({ conversations, acpProcesses, durableTasks, subscribed, publish, intervalMs = 1500 }) {
  function list() {
    const known = new Map(), groups = new Map(), active = [];
    const working = ({ profileId, sessionId }) => {
      const key = `${profileId}:${sessionId}`;
      if (!known.has(key)) {
        known.set(key, Boolean(acpProcesses.get(profileId)?.listBackgroundTasks?.(sessionId)?.length
          || durableTasks?.isActive(profileId, sessionId)));
      }
      return known.get(key);
    };
    for (const rows of conversations.values()) for (const row of rows.values()) {
      if (row.handoffGroup) groups.set(row.handoffGroup, [...(groups.get(row.handoffGroup) || []), ...originsOf([row])]);
    }
    for (const [profileId, rows] of conversations) for (const [sessionId, row] of rows) {
      if (row.archivedAt) continue;
      const origins = row.handoffGroup ? groups.get(row.handoffGroup) : originsOf([row]);
      if ([{ profileId, sessionId }, ...origins].some(working)) active.push({ profileId, sessionId });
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
