// Coalesces pending requests. The caller owns snapshots, I/O and resource lifetime.
export function createCheckpointScheduler({ submit, delayMs = 500, onError = console.error }) {
  let revision = 0, pending, active, timer, failure;
  const waiters = [];
  function settle(version, error) {
    for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i].version <= version) {
      const waiter = waiters.splice(i, 1)[0];
      if (error) waiter.reject(error); else waiter.resolve();
    }
  }
  function dispatch() {
    if (failure || active || !pending) return;
    const version = pending; pending = undefined; active = version;
    // submit starts synchronously so explicit saves capture the current state.
    let result;
    try { result = submit(version); } catch (error) { result = Promise.reject(error); }
    Promise.resolve(result).then(() => finish(), error => finish(error));
    function finish(error) {
      if (active !== version) return;
      active = undefined; settle(version, error); dispatch();
    }
  }
  function checkpoint() {
    if (failure) return Promise.reject(failure);
    pending = ++revision;
    const done = new Promise((resolve, reject) => waiters.push({ version: pending, resolve, reject }));
    dispatch(); return done;
  }
  function schedule() {
    if (timer || failure) return;
    timer = setTimeout(() => { timer = undefined; void checkpoint().catch(onError); }, delayMs);
    timer.unref();
  }
  function save() { clearTimeout(timer); timer = undefined; return checkpoint(); }
  function stop(error = new Error('检查点调度已停止')) {
    failure = error; active = pending = undefined; clearTimeout(timer); timer = undefined;
    settle(Infinity, error);
  }
  return { checkpoint, schedule, save, stop };
}
