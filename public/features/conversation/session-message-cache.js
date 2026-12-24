// Bounded FIFO cache for already replayed transcript messages. It owns only
// cache bookkeeping; session loading and server revision checks stay in the
// application flow that composes it.
export function createSessionMessageCache({ maxEntries = 8, maxMessages = 800, maxBytes = 12 * 1024 * 1024 } = {}) {
  if (!Number.isInteger(maxEntries) || maxEntries < 1) throw new TypeError('maxEntries must be a positive integer');
  if (!Number.isInteger(maxMessages) || maxMessages < 1) throw new TypeError('maxMessages must be a positive integer');
  if (!Number.isFinite(maxBytes) || maxBytes < 1) throw new TypeError('maxBytes must be positive');

  const entries = new Map();
  let bytes = 0;

  function estimate(messages) {
    let size = 0;
    for (const message of messages || []) {
      size += 96;
      if (!message || typeof message !== 'object') continue;
      for (const [key, value] of Object.entries(message)) {
        size += key.length * 2;
        if (typeof value === 'string') size += value.length * 2;
      }
    }
    return size;
  }

  function remove(key) {
    const entry = entries.get(key);
    if (!entry) return false;
    entries.delete(key); bytes -= entry.bytes;
    return true;
  }

  function take(key) {
    const entry = entries.get(key);
    if (!entry) return undefined;
    remove(key);
    return entry;
  }

  function set(key, messages, historyVersion, before, contextUsage) {
    remove(key);
    if (!Array.isArray(messages) || messages.length > maxMessages) return false;
    const weight = estimate(messages);
    if (weight > maxBytes) return false;
    entries.set(key, { messages, historyVersion, before, contextUsage, bytes: weight });
    bytes += weight;
    while (entries.size > maxEntries || bytes > maxBytes) remove(entries.keys().next().value);
    return entries.has(key);
  }

  return {
    get: key => entries.get(key),
    take,
    set,
    delete: remove,
    clear() { entries.clear(); bytes = 0; },
    get size() { return entries.size; },
    get bytes() { return bytes; },
  };
}
