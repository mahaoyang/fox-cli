// Keep rendering live packets while a read is pending. Only a full replacement
// needs the tail that arrived after the server took its snapshot.
export function createHistorySnapshot({ currentView, readPage }) {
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
    const pending = { sessionId, current: currentView(), packets: [] };
    active = pending;
    try {
      let snapshot = await request();
      while (active === pending && pending.current()) {
        const [epoch, revision] = snapshot.historyVersion?.split(':') || [];
        const changed = pending.packets.some(packet => packet.historyVersion && packet.historyVersion.split(':')[0] !== epoch);
        if (changed || pending.overflow) {
          pending.packets = [];
          pending.overflow = false;
          const page = await readPage(sessionId);
          snapshot = { ...snapshot, ...page, historyStart: page.start, historyBefore: page.before };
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
