export const citePattern = /⟦框图修改:([^⟧\n]+)⟧/g;
export function readCites(encoded) {
  if (encoded.length > 256000) throw new Error('框图修改内容过长');
  const value = JSON.parse(decodeURIComponent(encoded));
  if (!value || !Array.isArray(value.items) || !value.items.length || value.items.length > 100) throw new Error('无效的框图修改');
  if (value.items.some(item => !item || typeof item.instruction !== 'string' || !item.instruction.trim())) throw new Error('修改要求不能为空');
  return value;
}
export function citeToken(value) { return `⟦框图修改:${encodeURIComponent(JSON.stringify(value))}⟧`; }
export function citeInstructions(value) {
  return '\n请按以下逐条批注修改；定位是引用快照，如对象失效请说明，不要改动其他对象。存在 fox-live 实时图时通过协议更新并确认事件；否则输出完整 fox-flow JSON。保留未改节点的 ID。\n' + JSON.stringify(value, null, 2) + '\n';
}

// The composer draft owns pending citations. Card notes are a projection of these tokens.
export function draftCites(value) {
  return [...value.matchAll(citePattern)].flatMap(match => {
    try { return readCites(match[1]).items; } catch { return []; }
  });
}

export function replaceDraftCites(value, items) {
  return value.replace(citePattern, '') + items
    .filter(item => item.instruction.trim())
    .map(item => citeToken({ title: item.graph, items: [item] })).join('');
}

export function citeLocation(item) {
  return [Number.isFinite(item.seconds) ? `${item.seconds.toFixed(2)} 秒` : '',
    item.line ? `第 ${item.line} 行` : ''].filter(Boolean).join(' · ');
}

export function citeSummary(data) {
  if (data.items.length !== 1) return `框图修改 · ${data.items.length} 条`;
  const { label = '修改', instruction } = data.items[0];
  const excerpt = instruction.replace(/\s+/g, ' ').trim();
  return `${label} · ${excerpt.slice(0, 22)}${excerpt.length > 22 ? '…' : ''}`;
}
