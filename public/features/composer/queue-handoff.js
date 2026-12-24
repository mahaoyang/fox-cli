import { canJoinPrompt, queueCommandIds } from '../../../shared/policies/queue.js';

const HOLD_MS = 3000;
// Late save replies can still list an entry whose message is shown. One listed for longer was put back after a
// failed delivery and must be visible again.
const STALE_MS = 1500;

// A queued entry and its transcript message are updated by separate events, in either order. This decides which
// queue rows to show so that the text is on screen once at any moment: a row the server has taken stays until its
// message is rendered, and a row whose message is already rendered goes even if the queue still lists it.
export function createQueueHandoff({ rendered, onExpire, now = () => performance.now() }) {
  let scope, messages, seen = new Map(), unclaimed = new WeakMap(), timer;
  function claim(row, length) {
    for (let i = row.from; i < length; i++) {
      const message = messages[i];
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
    clearTimeout(timer);
    if (!queue.length && !seen.size) return [];
    const time = now();
    const queued = new Set(queue.map(entry => entry.id));
    const steering = new Set(queueCommandIds(work.queueSteering));
    const taken = new Set([...(work.queueConsumed || []), ...queueCommandIds(work.queueRunning)]);
    for (const entry of queue) {
      if (!canJoinPrompt(entry)) { seen.delete(entry.id); continue; }
      const row = seen.get(entry.id);
      if (row) Object.assign(row, { entry, missingAt: undefined });
      else seen.set(entry.id, { entry, from: view.length });
    }
    const held = [], hidden = new Set();
    let expires = Infinity;
    for (const [id, row] of seen) {
      if (row.claimedAt === undefined && claim(row, view.length)) row.claimedAt = time;
      if (queued.has(id)) {
        if (row.claimedAt !== undefined && time < row.claimedAt + STALE_MS) {
          hidden.add(id);
          expires = Math.min(expires, row.claimedAt + STALE_MS);
        } else if (row.claimedAt !== undefined) {
          // A restored entry is a new delivery attempt. Ignore its previous echo.
          seen.set(id, { entry: row.entry, from: view.length });
        }
        continue;
      }
      if (row.claimedAt !== undefined || (!steering.has(id) && !taken.has(id))) {
        seen.delete(id);
        continue;
      }
      // Start the grace period only after confirmation, even if no frame ran while waiting.
      if (steering.has(id)) row.missingAt = undefined;
      else {
        row.missingAt ??= time;
        const deadline = row.missingAt + HOLD_MS;
        if (time >= deadline) { seen.delete(id); continue; }
        expires = Math.min(expires, deadline);
      }
      held.push({ id, text: row.entry.text, delivering: true });
    }
    if (expires < Infinity) timer = setTimeout(onExpire, expires - time + 10);
    return [...held, ...queue.filter(entry => !hidden.has(entry.id))];
  };
}
