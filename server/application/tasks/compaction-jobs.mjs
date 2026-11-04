// Completed jobs remain queryable when a submission response is lost.
export function createCompactionManager({ waiters, rpc, operation }) {
  const jobs = new Map();
  const keyFor = (id, sessionId) => `${id}:${sessionId}`;
  function get(id, sessionId) { return jobs.get(keyFor(id, sessionId)); }
  function prepare(id, sessionId) {
    const key = keyFor(id, sessionId);
    let settle, timer;
    const terminal = new Promise(resolve => { settle = resolve; });
    waiters.set(key, settle);
    return async () => {
      try {
        const result = await rpc(id, operation(id, 'compact'), { sessionId });
        if (result?.compacted === true) settle({ status: 'completed' });
        else if (result?.compacted === false || result?.success === false || result?.error) settle({ status: 'failed', error: result.error || result.message });
        timer = setTimeout(() => settle({ status: 'unconfirmed' }), 30000);
        return { result, ...await terminal };
      } finally { clearTimeout(timer); waiters.delete(key); }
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
  return { get, prepare, start };
}
