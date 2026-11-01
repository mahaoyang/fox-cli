// Two triggers share one eligibility check and one in-flight guard:
//  1. usage: a live context-percentage notification at or above the threshold (checked first, needs no input);
//  2. edit: a non-empty composer edit, which covers sessions whose CLI reports usage late or not at all.
// Restoring a draft uses promptchange and history replay never reaches handleUpdate's live path, so neither enters here.
// Both triggers stay subject to the per-turn lock (`blocked`): once a turn has been compacted, nothing compacts again.
export function bindAutoCompact({ input, snapshot, compact }) {
  const pending = new Set();
  // Closed interval on the displayed precision (one decimal): a context shown as 80.0% compacts at an 80% threshold.
  // The edit path runs on every keystroke, so `snapshot()` must expose lazy getters and the checks run cheapest first:
  // settings and the usage number reject almost every event before any session, queue or DOM lookup happens.
  async function attempt(needsInput) {
    const s = snapshot();
    if (!s.enabled || s.usage == null || Math.round(s.usage * 10) / 10 < s.threshold) return;
    if (needsInput && !/\S/.test(input.value)) return;
    if (s.busy || s.blocked || s.queued || !s.supported || !s.running) return;
    const key = s.key;
    if (!key || pending.has(key)) return;
    pending.add(key);
    try { await compact(); }
    finally { pending.delete(key); }
  }
  function edited(event) {
    if (event.isComposing) return;
    return attempt(true);
  }
  input.addEventListener('input', edited);
  input.addEventListener('compositionend', edited);
  // Call after a live (non-history) usage update has been applied to the state.
  return { usageChanged: () => attempt(false) };
}
