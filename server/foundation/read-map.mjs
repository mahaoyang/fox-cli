// A live collection view deliberately exposes no structural mutation methods.
export function readMap(map) {
  return Object.freeze({
    get: key => map.get(key), has: key => map.has(key),
    keys: () => map.keys(), values: () => map.values(), entries: () => map.entries(),
    [Symbol.iterator]: () => map[Symbol.iterator](),
    get size() { return map.size; },
  });
}
