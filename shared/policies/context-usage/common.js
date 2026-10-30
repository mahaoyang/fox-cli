import { modelWindow } from './model-windows.js';
export const count = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
export const percent = value => count(value) == null ? null : Math.min(100, value);
export function contextSnapshot({ used, size, percentage, source, model, provider, basis = 'raw' }) {
  used = count(used); size = count(size); if (!size) size = null;
  const sizeSource = size ? 'native' : 'model-table';
  size ??= modelWindow(provider, model);
  percentage = percent(percentage);
  let countsEstimated = false;
  if (used == null && size && percentage != null) { used = Math.round(size * percentage / 100); countsEstimated = true; }
  const rawPercentage = used != null && size ? Math.min(100, used / size * 100) : null;
  const percentageEstimated = percentage == null && sizeSource === 'model-table';
  percentage ??= rawPercentage;
  if (percentage == null && used == null && size == null) return null;
  return { used, size, remaining: used != null && size ? Math.max(0, size - used) : null, percentage, rawPercentage, source, model, basis, sizeSource: size ? sizeSource : null, countsEstimated: countsEstimated || sizeSource === 'model-table', percentageEstimated };
}
