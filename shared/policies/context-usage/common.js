// Fox standard layer: the one shape every CLI's context figure is turned into.
// Nothing here knows about a particular CLI; that belongs in ./adapters/.
export const count = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
export const percent = value => count(value) == null ? null : Math.min(100, value);
export function contextSnapshot({ used, size, fallbackSize, percentage, source, model, basis = 'raw' }) {
  used = count(used); size = count(size); if (!size) size = null;
  const sizeSource = size ? 'native' : 'model-table';
  size ??= fallbackSize ?? null;
  percentage = percent(percentage);
  let countsEstimated = false;
  if (used == null && size && percentage != null) { used = Math.round(size * percentage / 100); countsEstimated = true; }
  const rawPercentage = used != null && size ? Math.min(100, used / size * 100) : null;
  const percentageEstimated = percentage == null && sizeSource === 'model-table';
  percentage ??= rawPercentage;
  if (percentage == null && used == null && size == null) return null;
  return { used, size, remaining: used != null && size ? Math.max(0, size - used) : null, percentage, rawPercentage, source, model, basis, sizeSource: size ? sizeSource : null, countsEstimated: countsEstimated || sizeSource === 'model-table', percentageEstimated };
}
// A null context invalidates the figure. `live` marks mid-reply progress that is shown but not stored.
export function contextPacket(sessionId, context, { live = false } = {}) {
  const fox = context ? { kind: 'context_usage', context, ...(live ? { live } : {}) } : { contextUsageInvalidated: true };
  return { sessionId, update: { sessionUpdate: 'session_info_update', _meta: { fox } } };
}
