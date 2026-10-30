// Prefer the Codex bucket; never use an unrelated model allowance.
export function codexLimits(usage) {
  return usage?.rateLimitsByLimitId?.codex || usage?.rateLimits || null;
}

// Account quota snapshots are percentages, never per-turn/session charges.
export function codexRemaining(window) {
  return Number.isFinite(window?.usedPercent)
    ? `${Math.max(0, Math.min(100, 100 - window.usedPercent)).toFixed(0)}%` : '—%';
}
