// select-session and session-transcript use different names for page offsets.
function normalizeSnapshot({ start, before, ...entry }) {
  return { ...entry, historyStart: entry.historyStart ?? start, historyBefore: entry.historyBefore ?? before ?? null };
}

// Keep rendering live packets while a read is pending. Only a full replacement
// needs the tail that arrived after the server took its snapshot.
export function createHistorySnapshot({ currentView, readPage, completePage }) {
  let active, applied;
  function record(packet) {
    // An HTTP page can also overtake the corresponding stream events.
    const kind = packet.update?.sessionUpdate;
    if (applied?.sessionId === packet.sessionId && applied.current() &&
        ['user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'fox_compaction'].includes(kind)) {
      const [epoch, revision] = packet.historyVersion?.split(':') || [];
      if (epoch === applied.epoch && Number(revision) <= applied.revision) return false;
    }
    if (active?.sessionId === packet.sessionId && active.current()) {
      if (active.packets.length < 4096) active.packets.push(packet);
      else active.overflow = true;
    }
    return true;
  }
  async function read(sessionId, request) {
    active?.extension?.abort();
    const pending = { sessionId, current: currentView(), packets: [] };
    active = pending;
    try {
      async function readSnapshot(fetchPage) {
        const entry = normalizeSnapshot(await fetchPage());
        if (!completePage || !Array.isArray(entry.events) || entry.historyBefore == null ||
            active !== pending || !pending.current()) return entry;
        pending.extension = new AbortController();
        return completePage(sessionId, entry, pending.extension.signal);
      }
      let snapshot = await readSnapshot(request);
      while (active === pending && pending.current()) {
        const [epoch, revision] = snapshot.historyVersion?.split(':') || [];
        const changed = pending.packets.some(packet => packet.historyVersion && packet.historyVersion.split(':')[0] !== epoch);
        if (changed || pending.overflow) {
          pending.packets = [];
          pending.overflow = false;
          const page = await readSnapshot(() => readPage(sessionId));
          snapshot = { ...snapshot, ...page };
          continue;
        }
        if (!Array.isArray(snapshot.events)) return snapshot;
        applied = { sessionId, current: pending.current, epoch, revision: Number(revision) };
        const tail = pending.packets.filter(packet => !packet.historyVersion || Number(packet.historyVersion.split(':')[1]) > Number(revision));
        return { ...snapshot, tail };
      }
      // Another recovery now owns the transcript. Keep connection metadata only.
      return { ...snapshot, superseded: true, events: undefined };
    } finally {
      if (active === pending) active = undefined;
    }
  }
  return { read, record };
}
