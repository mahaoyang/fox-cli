// Editable text survives draft restoration, queue edits and history recall.
export const backgroundPrefix = '【后台执行：';

export function parseBackgrounds(text) {
  const source = String(text ?? '');
  const tasks = [];
  let cursor = 0;
  while (cursor < source.length) {
    const start = source.indexOf(backgroundPrefix, cursor);
    if (start < 0) break;
    const from = start + backgroundPrefix.length;
    let depth = 1;
    let closedAt = -1;
    for (let i = from; i < source.length; i++) {
      if (source[i] === '【') depth++;
      if (source[i] === '】' && --depth === 0) {
        closedAt = i;
        break;
      }
    }
    if (closedAt >= 0) {
      const body = source.slice(from, closedAt);
      const end = closedAt + 1;
      tasks.push({
        start,
        from,
        to: closedAt,
        end,
        closed: true,
        body,
        error: body.trim() ? '' : '请在后台执行块内填写任务内容',
      });
      cursor = end;
    } else {
      tasks.push({
        start,
        from,
        to: source.length,
        end: source.length,
        closed: false,
        body: source.slice(from),
        error: '请补全后台任务的右括号 】',
      });
      break;
    }
  }
  return tasks;
}

export function backgroundError(text) {
  return parseBackgrounds(text).find(task => task.error)?.error || '';
}

export function parseBackground(text) {
  return parseBackgrounds(text)[0] || null;
}
