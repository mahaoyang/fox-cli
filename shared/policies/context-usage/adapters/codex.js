import { contextSnapshot, count } from '../common.js';
import { requestUsage } from '../request-usage.js';
import { modelWindow } from './model-windows.js';
// Matches Codex 0.165.0 protocol/TUI percent_of_context_window_remaining.
// https://github.com/openai/codex/blob/rust-v0.165.0/codex-rs/protocol/src/protocol.rs
export const CODEX_BASELINE_TOKENS = 12000;
export function codexRequestUsage(last) {
  const input = count(last?.inputTokens), cacheRead = count(last?.cachedInputTokens);
  return requestUsage({
    uncachedInput: input != null && cacheRead != null ? Math.max(0, input - cacheRead) : undefined,
    cacheRead, cacheWrite: last?.cacheWriteInputTokens, output: last?.outputTokens, reasoning: last?.reasoningOutputTokens,
  });
}
export function codexContext(usage, model, turnUsage) {
  if (!usage) return null;
  // `total` is lifetime billing, not the active context. Cached input is already included.
  const used = count(usage.last?.totalTokens);
  const size = count(usage.modelContextWindow) || modelWindow('codex', model);
  let percentage;
  if (used != null && size) {
    const effective = size - CODEX_BASELINE_TOKENS;
    const remaining = effective > 0 ? Math.max(0, effective - Math.max(0, used - CODEX_BASELINE_TOKENS)) : 0;
    percentage = effective > 0 ? 100 - Math.round(Math.min(1, remaining / effective) * 100) : 100;
  }
  const snapshot = contextSnapshot({ used, size: usage.modelContextWindow, fallbackSize: modelWindow('codex', model), percentage, source: 'codex', model, basis: 'codex-baseline' });
  if (snapshot && snapshot.sizeSource === 'model-table') snapshot.percentageEstimated = true;
  if (snapshot) {
    snapshot.requestUsage = codexRequestUsage(usage.last);
    if (turnUsage) snapshot.turnUsage = turnUsage;
    snapshot.notes = [`百分比与 Codex 终端一致，扣除 ${CODEX_BASELINE_TOKENS.toLocaleString('en-US')} token 固定基线；原始占用 ${snapshot.rawPercentage?.toFixed(1) ?? '—'}%`];
  }
  return snapshot;
}
