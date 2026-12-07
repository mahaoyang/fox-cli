import { contextPacket, contextSnapshot } from '../common.js';
import { modelWindow } from './model-windows.js';
export function kiroContext(meta, model) {
  if (meta.contextUsageInvalidated === true || meta.usagePercentage === null || meta.contextUsage?.usagePercentage === null) return null;
  const context = meta.contextUsage || {};
  const contextWindow = (meta.breakdown || meta.contextBreakdown)?.window || {};
  return contextSnapshot({ used: context.used, size: contextWindow.sizeTokens ?? context.size, fallbackSize: modelWindow('kiro', model), percentage: meta.usagePercentage ?? context.usagePercentage ?? contextWindow.usagePercentage, source: 'kiro', model });
}
// Kiro speaks ACP directly, so its packets are converted where they enter Fox.
export function normalizeKiroPacket(packet, model) {
  const meta = packet.update?._meta?.kiro;
  if (packet.update?.sessionUpdate !== 'session_info_update' || !meta) return packet;
  if (meta.contextUsageInvalidated !== true && meta.kind !== 'context_usage') return packet;
  const context = kiroContext(meta, model);
  if (context === null && meta.contextUsageInvalidated !== true && meta.usagePercentage !== null && meta.contextUsage?.usagePercentage !== null) return packet;
  return contextPacket(packet.sessionId, context);
}
