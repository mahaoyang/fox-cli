// Completed jobs remain queryable when a submission response is lost.
export function createCompactionManager({ waiters, rpc, operation }) {
  const jobs = new Map(), cancelling = new Set();
  const keyFor = (id, sessionId) => `${id}:${sessionId}`;
  function get(id, sessionId) { return jobs.get(keyFor(id, sessionId)); }
  function isCancelling(id, sessionId) { return cancelling.has(keyFor(id, sessionId)); }
  function requestCancel(id, sessionId) { cancelling.add(keyFor(id, sessionId)); }
  function forceCancel(id, sessionId) {
    const key = keyFor(id, sessionId);
    cancelling.add(key);
    waiters.get(key)?.({ status: 'cancelled' });
  }
  function clearCancel(id, sessionId) { cancelling.delete(keyFor(id, sessionId)); }
  function prepare(id, sessionId) {
    const key = keyFor(id, sessionId);
    let settle, timer;
    const terminal = new Promise(resolve => { settle = resolve; });
    waiters.set(key, settle);
    return async () => {
      try {
        if (cancelling.has(key)) { settle({ status: 'cancelled' }); return await terminal; }
        const request = Promise.resolve().then(() => rpc(id, operation(id, 'compact'), { sessionId }));
        const first = await Promise.race([
          request.then(result => ({ result }), error => ({ error })),
          terminal.then(outcome => ({ outcome })),
        ]);
        if (first.outcome) return first.outcome;
        if (first.error) {
          if (cancelling.has(key)) { settle({ status: 'cancelled' }); return await terminal; }
          throw first.error;
        }
        const result = first.result;
        if (result?.compacted === true) settle({ status: 'completed' });
        else if (result?.compacted === false || result?.success === false || result?.error) {
          settle(cancelling.has(key) ? { status: 'cancelled' } : { status: 'failed', error: result.error || result.message });
        }
        timer = setTimeout(() => settle({ status: 'unconfirmed' }), 30000);
        return { result, ...await terminal };
      } finally { clearTimeout(timer); waiters.delete(key); cancelling.delete(key); }
    };
  }
  function start(id, sessionId, jobId, run) {
    const key = keyFor(id, sessionId);
    const job = { jobId, status: 'running' };
    jobs.set(key, job);
    void run().then(outcome => Object.assign(job, outcome), error => Object.assign(job, { status: 'failed', error: error.message })).finally(() => {
      setTimeout(() => { if (jobs.get(key) === job) jobs.delete(key); }, 600000).unref();
    });
    return job;
  }
  return { get, isCancelling, prepare, requestCancel, forceCancel, clearCancel, start };
}
