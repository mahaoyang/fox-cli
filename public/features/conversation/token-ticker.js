// Display-only smoothing for the live token badge; never feeds usage statistics.

function formatCount(value) {
  const count = Math.floor(value);
  if (count >= 1_000_000_000) return baseUnit(count, 1_000_000_000, 'b');
  if (count >= 1_000_000) return baseUnit(count, 1_000_000, 'm');
  if (count >= 1_000) return baseUnit(count, 1_000, 'k');
  return String(count);
}

function baseUnit(count, divisor, suffix) {
  const rounded = Math.round(count / (divisor / 10)) / 10;
  // Keep the lower unit below 1000 until the count reaches the next threshold.
  return (suffix === 'b' ? rounded : Math.min(rounded, 999.9)).toFixed(1) + suffix;
}

export function createTokenTicker() {
  let shown = 0, target = 0, turn;
  const text = () => shown >= 1 ? ` · ↓ ≈${formatCount(shown)} tokens` : '';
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
