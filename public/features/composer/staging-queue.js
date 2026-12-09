// Per-session client-side staging queue for messages waiting on async attachment
// uploads (or strictly ordered behind an earlier staging message).
//
// Design:
// - Optimistic reads: list(key) returns the live staging entries immediately so the UI
//   renders them with 0ms latency alongside the durable server queue.
// - Serialized writes: per-session FIFO promise chain guarantees messages commit to the
//   server queue in exact user submission order.
// - Local cancellation: canceling a staging entry immediately removes it from the UI
//   and marks it canceled so any in-flight upload result is silently discarded.
export function createStagingQueue({ onChange = () => {} } = {}) {
  const lists = new Map();
  const chains = new Map();

  function list(key) {
    return (key && lists.get(key)) || [];
  }

  function has(key) {
    return Boolean(key && (lists.has(key) || chains.has(key)));
  }

  function remove(key, entry) {
    const items = lists.get(key);
    if (!items) return false;
    const index = items.indexOf(entry);
    if (index === -1) return false;
    items.splice(index, 1);
    if (!items.length) lists.delete(key);
    onChange(key);
    return true;
  }

  function cancel(key, id) {
    const items = lists.get(key);
    if (!items) return false;
    const entry = items.find(item => item.id === id);
    if (!entry) return false;
    entry.cancel();
    return remove(key, entry);
  }

  function enqueue(key, { text, resolve, commit, onError, onFinally }) {
    let stopWaiting;
    const canceled = new Promise(resolve => { stopWaiting = resolve; });
    const entry = {
      id: crypto.randomUUID(), text, staging: true, canceled: false,
      cancel() {
        entry.canceled = true;
        stopWaiting();
      },
    };
    let items = lists.get(key);
    if (!items) { items = []; lists.set(key, items); }
    items.push(entry);
    onChange(key);

    const isCanceled = () => entry.canceled;
    const prev = chains.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(async () => {
      let resolvedText;
      try {
        if (entry.canceled) return;
        resolvedText = await Promise.race([resolve(), canceled]);
        if (entry.canceled) return;
        await commit(resolvedText, {
          isCanceled,
          onQueued: () => remove(key, entry),
        });
      } catch (error) {
        if (!entry.canceled) await onError?.(error, resolvedText, isCanceled);
      } finally {
        remove(key, entry);
        onFinally?.();
      }
    });
    chains.set(key, next);
    const release = () => {
      if (chains.get(key) === next) chains.delete(key);
    };
    next.then(release, release);
    return entry;
  }

  function discard(profileId, sessionId) {
    for (const [key, entries] of lists) {
      if (sessionId ? key !== `${profileId}:${sessionId}` : !key.startsWith(`${profileId}:`)) continue;
      for (const entry of entries) entry.cancel();
      lists.delete(key);
      onChange(key);
    }
  }
  return { list, has, enqueue, cancel, discard, wait: key => chains.get(key) };
}
