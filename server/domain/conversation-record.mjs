// Avoid invoking the lazy history accessor when projecting metadata.
export function conversationMetadata(entry, excluded = []) {
  const skip = new Set(['events', 'restoring', ...excluded]);
  return Object.fromEntries(Object.keys(entry).filter(key => !skip.has(key)).map(key => [key, entry[key]]));
}
