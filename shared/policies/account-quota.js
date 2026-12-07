// Account allowances are independent of session context and per-turn charges.
export function billingResetSeconds(value) {
  if (value == null || value === '') return NaN;
  const numeric = typeof value === 'number' || /^\d+(\.\d+)?$/.test(value) ? Number(value) : NaN;
  return Number.isFinite(numeric) ? (numeric >= 1e12 ? numeric / 1000 : numeric) : Date.parse(value) / 1000;
}

export function quotaResetPassed(seconds, now) {
  return Number.isFinite(seconds) && seconds > 0 && seconds * 1000 <= now;
}

export function creditAllowance(usage) {
  return usage?.usageBreakdowns?.find(item => item.resourceType === 'CREDIT');
}

export function creditRemaining(credit) {
  if (credit?.hasLimit === false) return Infinity;
  if (!Number.isFinite(credit?.limit) || !Number.isFinite(credit?.used)) return null;
  return Math.max(0, credit.limit - credit.used);
}

export function accountRateLimits(provider, usage) {
  if (provider === 'codex') return usage?.rateLimitsByLimitId?.codex || usage?.rateLimits || null;
  return usage?.rateLimits || null;
}

export function accountQuotaExhausted(provider, usage, now) {
  if (provider === 'deepseek') return usage?.is_available === false;
  if (provider === 'codex') {
    const limits = accountRateLimits(provider, usage);
    return [limits?.primary, limits?.secondary].some(bucket =>
      Number.isFinite(bucket?.usedPercent) && bucket.usedPercent >= 100 && !quotaResetPassed(bucket.resetsAt, now));
  }
  if (provider !== 'kiro') return false;
  return creditRemaining(creditAllowance(usage)) === 0 &&
    !(usage?.bonusCredits?.length || usage?.addOnCredits?.length) &&
    !quotaResetPassed(billingResetSeconds(usage?.billingCycleReset), now);
}
