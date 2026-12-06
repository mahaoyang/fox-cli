// Owns leases and reclamation. Session records never depend on these lifetimes.
export function createRuntimeResources({ processMaps, subscribed, busy, releaseProfile, log, idleMs = 60000, graceMs = 30000, now = Date.now, intervalMs = 1000 }) {
  const holds = new Map();
  const leases = new Map(), switchedAway = new Set(), releasing = new Set();
  function attached(id) { leases.delete(id); switchedAway.delete(id); }
  function detached(id) { leases.set(id, now() + (switchedAway.has(id) ? idleMs : graceMs)); }
  function release(id) {
    switchedAway.add(id);
    if (!subscribed(id)) leases.set(id, now() + idleMs);
  }
  function acquire(id) {
    let owners = holds.get(id);
    if (!owners) holds.set(id, owners = new Set());
    const token = Symbol();
    owners.add(token);
    return () => {
      if (holds.get(id) !== owners || !owners.delete(token) || owners.size) return;
      holds.delete(id);
      if (!subscribed(id)) leases.set(id, now() + idleMs);
    };
  }
  function forget(id) { leases.delete(id); switchedAway.delete(id); holds.delete(id); }
  async function tick() {
    const ids = new Set(processMaps.flatMap(map => [...map.keys()]));
    for (const id of leases.keys()) if (!ids.has(id)) forget(id);
    await Promise.all([...ids].map(async id => {
      if (releasing.has(id)) return;
      if (subscribed(id)) { leases.delete(id); return; }
      if (holds.has(id) || busy(id)) { leases.set(id, now() + idleMs); return; }
      if (!leases.has(id)) leases.set(id, now() + graceMs);
      if (now() < leases.get(id)) return;
      leases.delete(id); releasing.add(id);
      try { await releaseProfile(id); }
      catch (error) { log(id, error); }
      finally { releasing.delete(id); }
    }));
  }
  const timer = setInterval(() => { void tick(); }, intervalMs);
  timer.unref();
  function dispose() { clearInterval(timer); leases.clear(); switchedAway.clear(); holds.clear(); }
  return { acquire, attached, detached, release, forget, tick, dispose };
}
