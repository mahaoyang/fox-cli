import { billingResetSeconds } from '../../../shared/policies/account-quota.js';

export function billingResetCountdown(value, now = Date.now()) {
  if (value == null || value === '') return '';
  return resetCountdown(billingResetSeconds(value), now);
}

// Choose the unit from exact remaining time; truncate only the displayed value.
export function resetCountdown(resetsAt, now = Date.now()) {
  if (!Number.isFinite(resetsAt) || resetsAt <= 0) return '';
  const minutes = Math.max(0, (resetsAt * 1000 - now) / 60000);
  if (minutes >= 1.5 * 1440) return `${Math.floor(minutes / 1440)}天`;
  if (minutes >= 1.5 * 60) return `${Math.floor(minutes / 60)}小时`;
  return `${Math.floor(minutes)}分钟`;
}
