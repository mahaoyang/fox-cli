import { contextSnapshot, count } from './common.js';
// Only for histories saved before packets were normalized on the way in.
import { kiroContext } from './adapters/kiro.js';
import { modelWindow } from './adapters/model-windows.js';
export function readContextUpdate(update, { provider, model } = {}) {
  if (update?.sessionUpdate === 'usage_update') {
    // ACP's native current-context counters, independent of cumulative turn billing.
    const snapshot = contextSnapshot({ used: update.used, size: update.size, fallbackSize: modelWindow(provider, model), source: 'acp', model });
    if (snapshot?.used == null && snapshot?.sizeSource !== 'native') return undefined;
    if (count(update.cost?.amount) != null && typeof update.cost.currency === 'string') snapshot.sessionCost = update.cost;
    return snapshot;
  }
  if (update?.sessionUpdate !== 'session_info_update') return undefined;
  const meta = update._meta?.fox || update._meta?.kiro || {};
  if (meta.contextUsageInvalidated === true) return null;
  if (meta.kind !== 'context_usage' && !meta.contextUsage) return undefined;
  if (meta.context) return meta.context;
  if (provider === 'kiro' || update._meta?.kiro) return kiroContext(meta, model);
  if (meta.usagePercentage === null) return null;
  return contextSnapshot({ percentage: meta.usagePercentage, source: provider || 'cli', model }) ?? undefined;
}
// The stored history is the record of context occupancy: undefined = never
// reported, null = invalidated since (compaction, model switch).
export function latestContext(events = [], options) {
  for (let index = events.length - 1; index >= 0; index--) {
    const packet = events[index];
    const update = packet.update || packet;
    if (packet.historyOnly || update._meta?.fox?.live) continue;
    const context = readContextUpdate(update, options);
    if (context !== undefined) return context;
  }
  return undefined;
}
const tokens = n => n >= 1e6 ? `${+(n / 1e6).toFixed(2)}M` : n >= 1000 ? `${+(n / 1000).toFixed(1)}K` : String(Math.round(n));
// One line per scope: what went in (and how much of it was cached), what came out.
function usageLine(label, usage) {
  if (!usage) return '';
  const parts = [usage.uncachedInput, usage.cacheRead, usage.cacheWrite].filter(value => value != null);
  const input = usage.input ?? (parts.length ? parts.reduce((sum, value) => sum + value, 0) : null);
  const requests = usage.requests ?? usage.observedRequests;
  const cached = input && usage.cacheRead ? `（缓存 ${Math.round(Math.min(1, usage.cacheRead / input) * 100)}%）` : '';
  const values = [requests != null && `${requests} 次请求`, input != null && `输入 ${tokens(input)}${cached}`, usage.output != null && `输出 ${tokens(usage.output)}`].filter(Boolean);
  return values.length ? `${label}：${values.join('，')}` : '';
}
export function contextTooltip(snapshot, { brief = false } = {}) {
  if (!snapshot) return '上下文用量\n首次回复后显示';
  const p = snapshot.percentage, { used, size } = snapshot, about = snapshot.countsEstimated ? '约 ' : '';
  const lines = [p == null ? '上下文用量未知' : `上下文已用 ${p.toFixed(1)}%`];
  if (!brief || p == null) {
    if (used != null) lines.push(`${about}${tokens(used)}${size == null ? '' : ` / ${tokens(size)}`} tokens`);
    else if (size != null) lines.push(`总量 ${tokens(size)} tokens`);
    if (snapshot.sessionCost) lines.push(`会话费用 ${snapshot.sessionCost.amount} ${snapshot.sessionCost.currency}`);
  }
  // A turn of one request is that request.
  lines.push(snapshot.turnUsage?.requests === 1 ? '' : usageLine('最近请求', snapshot.requestUsage), usageLine('本轮', snapshot.turnUsage), usageLine('自动摘要', snapshot.maintenanceUsage));
  if (!brief || p == null) {
    if (snapshot.notes) lines.push(...snapshot.notes);
    else if (snapshot.sizeSource === 'model-table') lines.push('总量按模型资料估算');
  }
  return lines.filter(Boolean).join('\n');
}
