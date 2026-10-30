// Only a composer edit expresses intent to continue a conversation. Restoring a
// draft uses promptchange, so neither navigation nor history replay enters here.
export function bindAutoCompact({ input, snapshot, compact }) {
  const pending = new Set();
  async function edited(event) {
    if (event.isComposing || !input.value.trim()) return;
    const { key, enabled, busy, queued, blocked, supported, running, usage, threshold } = snapshot();
    if (!key || !enabled || busy || queued || blocked || !supported || !running || usage == null || usage < threshold || pending.has(key)) return;
    pending.add(key);
    try { await compact(); }
    finally { pending.delete(key); }
  }
  input.addEventListener('input', edited);
  input.addEventListener('compositionend', edited);
}
