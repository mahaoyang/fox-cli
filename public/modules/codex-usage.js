import { accountRateLimits } from '../../shared/policies/account-quota.js';

export const codexLimits = usage => accountRateLimits('codex', usage);

// Account quota snapshots are percentages, never per-turn/session charges.
export function codexRemaining(window) {
  return Number.isFinite(window?.usedPercent)
    ? `${Math.max(0, Math.min(100, 100 - window.usedPercent)).toFixed(0)}%` : '—%';
}
