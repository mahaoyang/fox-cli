import { RESULT_UNCONFIRMED } from '../../../shared/contracts/errors.js';
import { watchCompactionDeadline } from './compaction-deadline.mjs';

// Keep the polling contract, with the same identity and retention as all other tasks.
export function compactJob(task) {
  if (task?.kind !== 'compact') return null;
  return { jobId: task.taskId, status: task.status === 'succeeded' ? 'completed' : task.status,
    ...(task.error ? { error: task.error } : {}), ...task.result };
}

export function createCompactionManager({ waiters, rpc, operation, notify, settleCancelledPrompt, activity, logRuntime = () => {}, timeoutMs = 110_000, graceMs = 5000 }) {
  const cancelling = new Set();
  const keyFor = (id, sessionId) => `${id}:${sessionId}`;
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
    const method = operation(id, 'compact', sessionId);
    const details = { source: 'acp', profileId: id, sessionId, method };
    let settle, timer, stopDeadline, fallback, timeoutMessage;
    const terminal = new Promise(resolve => { settle = resolve; });
    waiters.set(key, settle);
    function expire(reason, limit) {
      if (cancelling.has(key)) return; // Manual cancellation owns its own fallback.
      timeoutMessage = reason === 'idle' ? `压缩超时（连续 ${limit / 1000} 秒未检测到明显活动）`
        : `压缩超时（${limit / 1000} 秒）`;
      cancelling.add(key);
      clearTimeout(timer);
      fallback = setTimeout(() => {
        settle({ status: 'unconfirmed', error: `${timeoutMessage} · 提供商未确认停止，请重新连接后核实` });
        settleCancelledPrompt(id, sessionId);
      }, graceMs);
      logRuntime({ ...details, event: 'compact-timeout', reason, timeoutMs: limit });
      try { notify(id, 'session/cancel', { sessionId }); }
      catch { /* The fallback also covers a disconnected transport. */ }
    }
    async function run() {
      try {
        if (cancelling.has(key)) { settle({ status: 'cancelled' }); return await terminal; }
        stopDeadline = watchCompactionDeadline({ sample: activity?.(id, sessionId), timeoutMs, expire });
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
        else if (!timeoutMessage) timer = setTimeout(() => settle({
          status: 'unconfirmed',
          error: '未收到完成通知',
        }), 30000);
        return { result, ...await terminal };
      } finally {
        clearTimeout(timer);
        stopDeadline?.();
        clearTimeout(fallback);
        waiters.delete(key);
        cancelling.delete(key);
      }
    }
    return async () => {
      const started = performance.now();
      let outcome;
      try {
        outcome = await run();
        if (timeoutMessage && outcome.status === 'cancelled') outcome = { status: 'failed', error: `${timeoutMessage} · 已停止` };
        return outcome;
      } finally {
        logRuntime({ ...details, event: 'compact-end', status: outcome?.status ?? 'failed', timedOut: Boolean(timeoutMessage),
          durationMs: Math.round(performance.now() - started) });
      }
    };
  }
  return { isCancelling, prepare, requestCancel, forceCancel, clearCancel };
}
