export const tabKey = (profileId, sessionId) => `${profileId}:${sessionId}`;
export const logicalKey = (profileId, session) => session.handoffGroup
  ? `handoff:${session.handoffGroup}` : tabKey(profileId, session.sessionId);

// Only confirmed operations change order. A server snapshot supplies the visible
// representatives, never evidence that a missing key was intentionally closed.
export function createTabLayout(state, initial, persist) {
  let order = Array.isArray(initial) ? initial.slice() : [];
  let initialized = false;
  function commit(keys) {
    const next = [...new Set(keys)];
    if (next.length === order.length && next.every((key, i) => key === order[i])) return;
    order = next;
    persist([...order]);
  }

  function project() {
    const visible = new Map(), aliases = new Map();
    for (const profile of state.instances) {
      if (profile.archived) continue;
      for (const session of profile.conversations || []) {
        const key = logicalKey(profile.id, session);
        aliases.set(tabKey(profile.id, session.sessionId), key);
        const active = profile.id === state.selected && session.sessionId === profile.sessionId;
        // A late handoff must not hide a branch the user navigated back to.
        if (session.handoffBackground && !active) continue;
        const priority = Number(active) * 2 + Number(session.handoffBackground === false);
        const previous = visible.get(key);
        if (!previous || priority > previous.priority ||
            (priority === previous.priority && (session.lastActivityAt || '') > (previous.session.lastActivityAt || ''))) {
          visible.set(key, { key, profile, session, active, priority });
        }
      }
    }
    const normalize = key => aliases.get(key) || key;
    const keys = new Set(order.map(normalize));
    // Entries seen only in a snapshot have no local position yet. Keep their
    // provisional order independent of account promotion and activity updates.
    const extra = [...visible.values()].filter(tab => !keys.has(tab.key));
    if (initialized && extra.length > 1) {
      extra.sort((a, b) => (a.session.createdAt || '').localeCompare(b.session.createdAt || '') || a.key.localeCompare(b.key));
    }
    for (const tab of extra) keys.add(tab.key);
    return { keys, visible, normalize };
  }

  function list() {
    const { keys, visible } = project();
    return [...keys].filter(key => visible.has(key)).map(key => visible.get(key));
  }

  // Which way the list moves between two sessions: 1 down, -1 up, 0 when they share a tab or one is not listed.
  function direction(from, to) {
    const { normalize } = project(), keys = list().map(tab => tab.key);
    const start = keys.indexOf(normalize(from)), end = keys.indexOf(normalize(to));
    return start < 0 || end < 0 ? 0 : Math.sign(end - start);
  }

  function initialize() {
    // One complete startup snapshot migrates legacy partial drag preferences.
    if (initialized) return;
    commit(list().map(tab => tab.key));
    initialized = true;
  }

  function open(key, before) {
    if (order.includes(key)) return;
    const index = order.indexOf(before);
    const next = [...order];
    next.splice(index < 0 ? order.length : index, 0, key);
    commit(next);
  }

  function replace(from, to) {
    if (from === to || !order.includes(from)) return;
    commit(order.filter(key => key !== to).map(key => key === from ? to : key));
  }

  function close(key) {
    const index = order.indexOf(key);
    const before = index < 0 ? undefined : order[index + 1];
    const left = new Set(order.slice(0, Math.max(0, index)));
    commit(order.filter(value => value !== key));
    const remaining = list().filter(tab => tab.key !== key);
    return { before, neighbor: remaining.findLast(tab => left.has(tab.key)) || remaining[0] };
  }

  function reorder(keys) {
    // A drag can finish after an unrelated open/close. Only permute surviving keys.
    const { visible, normalize } = project();
    const known = new Set(order.map(normalize));
    const moved = new Set(keys.map(normalize).filter(key => visible.has(key)));
    for (const key of moved) known.add(key);
    const sequence = moved.values();
    commit([...known].map(key => moved.has(key) ? sequence.next().value : key));
  }
  return { list, direction, initialize, open, replace, close, reorder };
}
