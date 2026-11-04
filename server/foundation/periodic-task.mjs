// Manual execution exposes failures; background execution reports them.
// Disposal cancels timers and drains in-flight work without executing again.
export function createPeriodicTask({ run, intervalMs, initialMs, onError = console.error }) {
  if (typeof run !== 'function' || typeof onError !== 'function') throw new TypeError('run and onError must be functions');
  if (!Number.isFinite(intervalMs) || intervalMs <= 0 || intervalMs > 2147483647) throw new RangeError('intervalMs must be a positive timer duration');
  if (initialMs !== undefined && (!Number.isFinite(initialMs) || initialMs < 0 || initialMs > 2147483647)) throw new RangeError('initialMs must be a nonnegative timer duration');
  let stopped = false, active, closing;
  function tick() {
    if (stopped) return Promise.resolve();
    if (active) return active;
    active = Promise.resolve().then(run).finally(() => { active = undefined; });
    return active;
  }
  function background() {
    // An observer failure must not create an unhandled timer rejection.
    void tick().catch(onError).catch(() => {});
  }
  const interval = setInterval(background, intervalMs);
  interval.unref();
  const initial = initialMs === undefined ? null : setTimeout(background, initialMs);
  initial?.unref();
  function dispose() {
    if (closing) return closing;
    stopped = true; clearInterval(interval); clearTimeout(initial);
    closing = Promise.resolve(active).catch(() => {});
    return closing;
  }
  return Object.freeze({ tick, dispose });
}
