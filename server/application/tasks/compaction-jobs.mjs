import { RESULT_UNCONFIRMED } from '../../../shared/contracts/errors.js';

// Completed jobs remain queryable when a submission response is lost.
export function createCompactionManager({ waiters, rpc, operation, notify, settleCancelledPrompt, logRuntime = () => {}, timeoutMs = 110000, providerTimeout = () => undefined, graceMs = 5000 }) {
  const jobs = new Map(), cancelling = new Set();
  const keyFor = (id, sessionId) => `${id}:${sessionId}`;
  function get(id, sessionId) { return jobs.get(keyFor(id, sessionId)); }
  function isCancelling(id, sessionId) { return cancelling.has(keyFor(id, sessionId)); }
  function requestCancel(id, sessionId) { cancelling.add(keyFor(id, sessionId)); }
  function forceCancel(id, sessionId) {
    const key = keyFor(id, sessionId);
    cancelling.add(key);
    waiters.get(key)?.({ status: 'unconfirmed', error: '提供商未确认停止' });
  }
  function clearCancel(id, sessionId) { cancelling.delete(keyFor(id, sessionId)); }
  function prepare(id, sessionId) {
    const key = keyFor(id, sessionId);
    const limit = providerTimeout(id) ?? timeoutMs;
    const method = operation(id, 'compact', sessionId);
    let settle, timer, deadline, fallback, timedOut = false;
    const terminal = new Promise(resolve => { settle = resolve; });
    waiters.set(key, settle);
    // Native RPCs need room for cancellation before the 120s transport limit.
    function expire() {
      timedOut = !cancelling.has(key);
      cancelling.add(key);
      clearTimeout(timer);
      fallback = setTimeout(() => {
        settle({ status: 'unconfirmed', error: '压缩超时 · 提供商未确认停止，请重新连接后核实' });
        settleCancelledPrompt(id, sessionId);
      }, graceMs);
      if (!timedOut) return;
      logRuntime({ source: 'acp', event: 'compact-timeout', profileId: id, sessionId, method, timeoutMs: limit });
      try { notify(id, 'session/cancel', { sessionId }); }
      catch { /* The fallback also covers a disconnected transport. */ }
    }
    async function run() {
      try {
        if (cancelling.has(key)) { settle({ status: 'cancelled' }); return await terminal; }
        deadline = setTimeout(expire, limit);
        const request = Promise.resolve().then(() => rpc(id, method, { sessionId }));
        const first = await Promise.race([
          request.then(result => ({ result }), error => ({ error })),
          terminal.then(outcome => ({ outcome })),
        ]);
        if (first.outcome) return first.outcome;
        if (first.error) {
          if (first.error.code === RESULT_UNCONFIRMED) return { status: 'unconfirmed', error: first.error.message };
          throw first.error;
        }
        const result = first.result;
        if (result?.compacted === true) settle({ status: 'completed' });
        else if (result?.stopReason === 'cancelled') settle({ status: 'cancelled' });
        else if (result?.compacted === false || result?.success === false || result?.error) {
          settle({ status: 'failed', error: result.error || result.message });
        }
        else if (result?.confirmationMissing) {
          // The adapter already waited for local confirmation.
          settle({ status: 'unconfirmed', error: result.confirmationMissing });
        }
        else if (!timedOut) timer = setTimeout(() => settle({
          status: 'unconfirmed',
          error: '未收到完成通知',
        }), 30000);
        return { result, ...await terminal };
      } finally {
        clearTimeout(timer);
        clearTimeout(deadline);
        clearTimeout(fallback);
        waiters.delete(key);
        cancelling.delete(key);
      }
    }
    return async () => {
      const outcome = await run();
      if (timedOut && outcome.status === 'cancelled') return { status: 'failed', error: '压缩超时 · 已停止' };
      return outcome;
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
