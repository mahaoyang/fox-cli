// Only inactive views live here. Array owners (standalone renderers) must not pin message history.
export function createTranscriptViewCache(limit = 32) {
  const recent = new Map(), transient = new WeakMap();
  const entries = key => key && typeof key === 'object' ? transient : recent;
  return {
    save(key, value) {
      const cache = entries(key);
      cache.delete(key);
      cache.set(key, value);
      if (recent.size > limit) recent.delete(recent.keys().next().value);
    },
    take(key) {
      const cache = entries(key);
      const value = cache.get(key);
      cache.delete(key);
      return value;
    },
  };
}
