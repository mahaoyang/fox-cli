// Editable text survives draft restoration, queue edits and history recall.
export const backgroundPrefix = '【后台执行：';
export function parseBackground(text) {
  const start = text.length - text.trimStart().length;
  if (!text.startsWith(backgroundPrefix, start)) return null;
  const from = start + backgroundPrefix.length;
  let depth = 1;
  for (let i = from; i < text.length; i++) {
    if (text[i] === '【') depth++;
    if (text[i] === '】' && --depth === 0) {
      const body = text.slice(from, i);
      return { body, end: i + 1, error: body.trim() ? '' : '请在括号内填写后台任务' };
    }
  }
  return { body: text.slice(from), end: text.length, error: '请补全后台任务的右括号 】' };
}
