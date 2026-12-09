import { count } from './common.js';

export function requestUsage(fields) {
  const entries = Object.entries(fields).filter(([, value]) => count(value) != null);
  return entries.length ? Object.fromEntries(entries) : null;
}

export function addRequestUsage(total, request) {
  if (!request) return total;
  const next = { ...total, requests: (total?.requests ?? 0) + 1 };
  for (const [key, value] of Object.entries(request)) next[key] = (next[key] ?? 0) + value;
  return next;
}
