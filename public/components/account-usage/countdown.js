import { billingResetSeconds } from '../../../shared/policies/account-quota.js';

export function billingResetCountdown(value, now = Date.now()) {
  if (value == null || value === '') return '';
  return resetCountdown(billingResetSeconds(value), now);
}

// The composer bar has no room for Chinese units: 2小时 -> 2h. Hover text keeps exact reset times.
export const shortCountdown = text => text.replace('分钟', 'm').replace('小时', 'h').replace('天', 'd');

// Choose the unit from exact remaining time; truncate only the displayed value.
export function resetCountdown(resetsAt, now = Date.now()) {
  if (!Number.isFinite(resetsAt) || resetsAt <= 0) return '';
  const minutes = Math.max(0, (resetsAt * 1000 - now) / 60000);
  if (minutes >= 1.5 * 1440) return `${Math.floor(minutes / 1440)}天`;
  if (minutes >= 1.5 * 60) return `${Math.floor(minutes / 60)}小时`;
  return `${Math.floor(minutes)}分钟`;
}

// Hover text: the clock alone today, the day by name tomorrow, otherwise the date.
export function shortTime(value, now = Date.now()) {
  const at = new Date(value), day = new Date(now);
  if (Number.isNaN(at.getTime())) return '';
  const clock = at.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (at.toDateString() === day.toDateString()) return clock;
  day.setDate(day.getDate() + 1);
  return `${at.toDateString() === day.toDateString() ? '明天' : `${at.getMonth() + 1}月${at.getDate()}日`} ${clock}`;
}
