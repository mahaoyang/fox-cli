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
export function contextTooltip(snapshot, { brief = false } = {}) {
  if (!snapshot) return '等待 CLI 上报上下文用量';
  const p = snapshot.percentage;
  const lines = [p == null ? '上下文占用未知' : `已用 ${p.toFixed(1)}% · 剩余 ${(100 - p).toFixed(1)}%`];
  const number = n => n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (!brief || p == null) {
    if (snapshot.used != null) lines.push(`已用 ${snapshot.countsEstimated ? '约 ' : ''}${number(snapshot.used)} tokens`);
    if (snapshot.remaining != null) lines.push(`余量 ${snapshot.countsEstimated ? '约 ' : ''}${number(snapshot.remaining)} tokens`);
    if (snapshot.size != null) lines.push(`总量 ${snapshot.sizeSource === 'model-table' ? '约 ' : ''}${number(snapshot.size)} tokens`);
    if (snapshot.sessionCost) lines.push(`原生会话累计成本 ${snapshot.sessionCost.amount} ${snapshot.sessionCost.currency}`);
    lines.push(snapshot.sizeSource === 'model-table' ? `总量：模型长度表兜底（${snapshot.model}）` : '来源：CLI 原生上报');
  }
  for (const [label, usage] of [['最近请求', snapshot.requestUsage], ['本轮累计', snapshot.turnUsage], ['自动摘要', snapshot.maintenanceUsage]]) {
    if (!usage) continue;
    const values = [['输入', usage.input], ['未命中输入', usage.uncachedInput], ['缓存读', usage.cacheRead], ['缓存写', usage.cacheWrite], ['输出', usage.output], ['其中推理', usage.reasoning]]
      .filter(([, value]) => value != null).map(([name, value]) => `${name} ${number(value)}`);
    if (usage.requests != null) values.unshift(`${usage.requests} 次请求`);
    if (usage.observedRequests != null) values.unshift(`观测到 ${usage.observedRequests} 次模型响应`);
    if (values.length) lines.push(`${label} · ${values.join(' · ')}`);
  }
  if (brief && p != null) return lines.join('\n');
  if (snapshot.notes) lines.push(...snapshot.notes);
  if (snapshot.basis === 'raw' && snapshot.countsEstimated && snapshot.sizeSource === 'native') lines.push('token 数量由原生百分比与窗口总量折算');
  return lines.join('\n');
}
