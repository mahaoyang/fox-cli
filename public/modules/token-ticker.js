// Display-only smoothing for the live token badge; never feeds usage statistics.

export function createTokenTicker() {
  let shown = 0, target = 0, turn;
  const text = () => shown >= 1 ? ` · ↓ ≈${Math.floor(shown).toLocaleString('en-US')} tokens` : '';
  return {
    text,
    reset() { shown = target = 0; turn = undefined; },
    // Within one turn the number never steps back, even when an actual count undercuts the estimate.
    aim(value, key) {
      if (key !== turn) { turn = key; shown = 0; }
      target = value;
    },
    // Called every 100ms: ease toward the latest observed count.
    tick() {
      if (shown < target) shown = Math.min(target, shown + Math.max(1, (target - shown) * 0.15));
      return text();
    },
  };
}
