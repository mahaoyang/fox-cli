// Prefer the Codex bucket; never normalize an unrelated model allowance.
export function codexLimits(usage) {
  return usage?.rateLimitsByLimitId?.codex || usage?.rateLimits || null;
}

export function plusWeek(usage) {
  const limits = codexLimits(usage);
  if (limits?.planType?.toLowerCase() !== 'plus') return null;
  const week = [limits.primary, limits.secondary].find(w => w?.windowDurationMins === 10080 && Number.isFinite(w.usedPercent));
  return week ? { used: Math.min(100, Math.max(0, week.usedPercent)) * 10, resetsAt: week.resetsAt } : null;
}

// These are account quota snapshots, never per-turn/session charges.
export function codexWeekRemaining(usage) {
  const week = plusWeek(usage);
  return week ? `${Number((1000 - week.used).toFixed(2))}` : '—';
}
