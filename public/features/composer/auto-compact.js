// Only a composer edit expresses intent to continue a conversation. Restoring a
// draft uses promptchange, so neither navigation nor history replay enters here.
export function bindAutoCompact({ input, snapshot, compact }) {
  const pending = new Set();
  // Closed interval on the displayed precision (one decimal): a context shown as 80.0% compacts at an 80% threshold.
  // Runs on every keystroke, so `snapshot()` must expose lazy getters and the checks run cheapest first:
  // settings and the usage number reject almost every event before any session, queue or DOM lookup happens.
  async function edited(event) {
    if (event.isComposing) return;
    const s = snapshot();
    if (!s.enabled || s.usage == null || Math.round(s.usage * 10) / 10 < s.threshold) return;
    if (!/\S/.test(input.value)) return;
    if (s.busy || s.blocked || s.queued || !s.supported || !s.running) return;
    const key = s.key;
    if (!key || pending.has(key)) return;
    pending.add(key);
    try { await compact(); }
    finally { pending.delete(key); }
  }
  input.addEventListener('input', edited);
  input.addEventListener('compositionend', edited);
}
