// Only prompt-based compaction with a dedicated worker can extend past
// the native RPC budget. A missing measurement is never evidence of a stall.
const intervalMs = 12_000;
const quietIntervals = 3;
const maximumMs = 300_000;

export function watchCompactionDeadline({ sample, timeoutMs, expire }) {
  let stopped = false, quiet = 0, probe, maximum;
  const fallback = () => setTimeout(() => finish('timeout', timeoutMs), timeoutMs);
  let deadline = fallback();
  function stop() {
    stopped = true;
    clearTimeout(deadline);
    clearTimeout(probe);
    clearTimeout(maximum);
  }
  function finish(reason, limit) {
    if (stopped) return;
    stop();
    expire(reason, limit);
  }
  async function check() {
    let active;
    try { active = await sample(); } catch { /* Keep the fallback deadline. */ }
    if (stopped) return;
    if (active === true) {
      clearTimeout(deadline);
      deadline = fallback();
    }
    quiet = active === false ? quiet + 1 : 0;
    if (quiet >= quietIntervals) return finish('idle', intervalMs * quietIntervals);
    probe = setTimeout(check, intervalMs);
  }
  if (sample) {
    maximum = setTimeout(() => finish('maximum', maximumMs), maximumMs);
    probe = setTimeout(check, intervalMs);
  }
  return stop;
}
