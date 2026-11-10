// Typed composer token. Persist it verbatim; expand only for the active send.
export const flowInstructionPattern = /⟦框图指令:([^⟧\n]+)⟧/g;
export function readFlowInstruction(encoded) {
  if (encoded.length > 256000) throw new Error('框图指令过长');
  const value = JSON.parse(decodeURIComponent(encoded));
  if (value?.version !== 1 || !['plan', 'analysis'].includes(value.mode) || typeof value.live !== 'boolean' || typeof value.text !== 'string' || !value.text.trim() || (value.protocol !== 'fox-storybook' && value.mode === 'analysis' && value.live)) throw new Error('无效的框图指令');
  return value;
}
export function flowInstructionToken(value) {
  const encoded = encodeURIComponent(JSON.stringify({ ...value, version: 1 }));
  readFlowInstruction(encoded);
  return `⟦框图指令:${encoded}⟧`;
}
export function flowInstructionLabel(value) {
  return `${value.protocol === 'fox-storybook' ? '故事书' : '框图'}${value.mode === 'plan' ? '规划' : '分析'} · ${value.live ? '实时' : '非实时'}`;
}
// Do not guess from natural-language protocol names: users can discuss them.
// Invalid tokens remain visible, rather than silently dropping user content.
export function omitFlowInstructions(text, { placeholder = false } = {}) {
  let removed = false;
  const result = String(text ?? '').replace(flowInstructionPattern, (token, encoded) => {
    try { readFlowInstruction(encoded); removed = true; return ''; } catch { return token; }
  });
  return removed && !result.trim() && placeholder ? '[本轮框图请求，一次性指令已省略]' : result;
}
