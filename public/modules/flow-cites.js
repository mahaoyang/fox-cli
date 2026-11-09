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
  return '\n请按以下逐条批注修改；定位是引用快照，如对象失效请说明，不要改动其他对象。更新框图时输出完整 fox-flow JSON，保留未改节点的 ID。\n' + JSON.stringify(value, null, 2) + '\n';
}
