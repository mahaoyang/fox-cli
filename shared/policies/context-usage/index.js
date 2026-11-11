import { contextSnapshot } from './common.js';
import { kiroContext } from './kiro.js';
import { CODEX_BASELINE_TOKENS } from './codex.js';
export function readContextUpdate(update, { provider, model } = {}) {
  if (update?.sessionUpdate === 'usage_update') {
    // ACP's native current-context counters, independent of cumulative turn billing.
    return contextSnapshot({ used: update.used, size: update.size, source: provider === 'factory' ? 'factory-acp' : 'acp', provider, model }) ?? undefined;
  }
  if (update?.sessionUpdate !== 'session_info_update') return undefined;
  const meta = update._meta?.fox || update._meta?.kiro || {};
  if (meta.contextUsageInvalidated === true) return null;
  if (meta.kind !== 'context_usage' && !meta.contextUsage) return undefined;
  if (meta.context) return meta.context;
  if (provider === 'kiro' || update._meta?.kiro) return kiroContext(meta, model);
  if (meta.usagePercentage === null) return null;
  return contextSnapshot({ percentage: meta.usagePercentage, source: provider || 'cli', provider, model }) ?? undefined;
}
export function readContextResult(result, { provider, model } = {}) {
  if (result?.context) return result.context;
  if (provider === 'kiro' && result?.breakdown) return kiroContext({ breakdown: result.breakdown }, model);
  return undefined;
}
export function contextTooltip(snapshot) {
  if (!snapshot) return '等待 CLI 上报上下文用量';
  const p = snapshot.percentage;
  const lines = [p == null ? '上下文占用未知' : `已用 ${p.toFixed(1)}% · 剩余 ${(100 - p).toFixed(1)}%`];
  const number = n => n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (snapshot.used != null) lines.push(`已用 ${snapshot.countsEstimated ? '约 ' : ''}${number(snapshot.used)} tokens`);
  if (snapshot.remaining != null) lines.push(`余量 ${snapshot.countsEstimated ? '约 ' : ''}${number(snapshot.remaining)} tokens`);
  if (snapshot.size != null) lines.push(`总量 ${snapshot.sizeSource === 'model-table' ? '约 ' : ''}${number(snapshot.size)} tokens`);
  lines.push(snapshot.sizeSource === 'model-table' ? `总量：模型长度表兜底（${snapshot.model}）` : '来源：CLI 原生上报');
  if (snapshot.source === 'factory-acp') lines.push('总量为 Droid 上报的压缩阈值；由 ACP 事件更新，不额外查询');
  if (snapshot.source === 'deepseek') lines.push('来源：DeepSeek API 最近一次请求用量（含输出），上下文占比为估算');
  if (snapshot.basis === 'codex-baseline') lines.push(`百分比与 Codex 终端一致，扣除 ${number(CODEX_BASELINE_TOKENS)} token 固定基线；原始占用 ${snapshot.rawPercentage?.toFixed(1) ?? '—'}%`);
  else if (snapshot.countsEstimated && snapshot.sizeSource === 'native') lines.push('token 数量由原生百分比与窗口总量折算');
  return lines.join('\n');
}
