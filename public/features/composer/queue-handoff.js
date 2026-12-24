import { reservedQueueIds } from '../../../shared/policies/queue.js';

const HOLD_MS = 3000;
// Late save replies can still list an entry whose message is shown. One listed for longer was put back after a
// failed delivery and must be visible again.
const STALE_MS = 1500;

// A queued entry and its transcript message are updated by separate events, in either order. This decides which
// queue rows to show so that the text is on screen once at any moment: a row the server has taken stays until its
// message is rendered, and a row whose message is already rendered goes even if the queue still lists it.
export function createQueueHandoff({ rendered, onExpire, now = () => performance.now() }) {
  let scope, messages, seen = new Map(), unclaimed = new WeakMap(), timer;
  function claim(row, shown) {
    for (const message of shown.slice(row.from)) {
      if (message.role !== 'user') continue;
      // Entries sent together arrive as one message, one per line.
      const text = unclaimed.get(message) ?? `\n${message.text}\n`, at = text.indexOf(`\n${row.entry.text}\n`);
      if (at < 0) continue;
      unclaimed.set(message, text.slice(0, at) + text.slice(at + row.entry.text.length + 1));
      return true;
    }
    return false;
  }
  return function visibleQueue(key, queue, work) {
    const view = rendered();
    if (scope !== key || messages !== view.messages) { scope = key; messages = view.messages; seen = new Map(); unclaimed = new WeakMap(); }
    const shown = view.messages.slice(0, view.length), queued = new Set(queue.map(entry => entry.id));
    const taken = new Set([...(work.queueConsumed || []), ...reservedQueueIds(work)]);
    for (const entry of queue) {
      const row = seen.get(entry.id);
      if (row) Object.assign(row, { entry, missingAt: undefined });
      else if (entry.kind !== 'compact' && !entry.text.startsWith('/')) seen.set(entry.id, { entry, from: shown.length });
    }
    const held = [];
    let expires = Infinity;
    for (const [id, row] of seen) {
      if (row.claimedAt === undefined && claim(row, shown)) row.claimedAt = now();
      if (queued.has(id)) {
        if (row.claimedAt !== undefined && now() < row.claimedAt + STALE_MS) expires = Math.min(expires, row.claimedAt + STALE_MS);
        continue;
      }
      row.missingAt ??= now();
      // Entries the user removed were never taken by the server.
      if (row.claimedAt !== undefined || !taken.has(id) || now() - row.missingAt >= HOLD_MS) { seen.delete(id); continue; }
      held.push({ id, text: row.entry.text, delivering: true });
      expires = Math.min(expires, row.missingAt + HOLD_MS);
    }
    clearTimeout(timer);
    if (expires < Infinity) timer = setTimeout(onExpire, expires - now() + 10);
    return [...held, ...queue.filter(entry => !(now() < seen.get(entry.id)?.claimedAt + STALE_MS))];
  };
}
