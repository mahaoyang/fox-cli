import { contextSnapshot } from './common.js';
// Only for histories saved before packets were normalized on the way in.
import { kiroContext } from './adapters/kiro.js';
import { modelWindow } from './adapters/model-windows.js';
export function readContextUpdate(update, { provider, model } = {}) {
  if (update?.sessionUpdate === 'usage_update') {
    // ACP's native current-context counters, independent of cumulative turn billing.
    const snapshot = contextSnapshot({ used: update.used, size: update.size, fallbackSize: modelWindow(provider, model), source: 'acp', model });
    return snapshot?.used != null || snapshot?.sizeSource === 'native' ? snapshot : undefined;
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
export function contextTooltip(snapshot, { brief = false } = {}) {
  if (!snapshot) return '等待 CLI 上报上下文用量';
  const p = snapshot.percentage;
  const lines = [p == null ? '上下文占用未知' : `已用 ${p.toFixed(1)}% · 剩余 ${(100 - p).toFixed(1)}%`];
  if (brief && p != null) return lines[0];
  const number = n => n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (snapshot.used != null) lines.push(`已用 ${snapshot.countsEstimated ? '约 ' : ''}${number(snapshot.used)} tokens`);
  if (snapshot.remaining != null) lines.push(`余量 ${snapshot.countsEstimated ? '约 ' : ''}${number(snapshot.remaining)} tokens`);
  if (snapshot.size != null) lines.push(`总量 ${snapshot.sizeSource === 'model-table' ? '约 ' : ''}${number(snapshot.size)} tokens`);
  lines.push(snapshot.sizeSource === 'model-table' ? `总量：模型长度表兜底（${snapshot.model}）` : '来源：CLI 原生上报');
  if (snapshot.notes) lines.push(...snapshot.notes);
  if (snapshot.basis === 'raw' && snapshot.countsEstimated && snapshot.sizeSource === 'native') lines.push('token 数量由原生百分比与窗口总量折算');
  return lines.join('\n');
}
