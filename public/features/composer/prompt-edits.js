import { inlineTokenPattern } from '../../../shared/contracts/attachment.js';
import { backgroundPrefix, backgroundSuffix, closedBackgrounds } from '../../../shared/policies/background-request.js';

// All offsets refer to the serialized draft, including delimiters and attachment tokens.
export function backgroundInsertion(text, start, end) {
  if (closedBackgrounds(text).some(task => start < task.end && end > task.start)) return null;
  return {
    text: backgroundPrefix + text.slice(start, end) + backgroundSuffix,
    caret: start === end ? start + backgroundPrefix.length : undefined,
  };
}

// A selection may replace a task body or whole tasks, never half a shell.
export function splitsTask(text, start, end) {
  return start !== end && closedBackgrounds(text).some(task =>
    start < task.end && end > task.start &&
    !(start >= task.from && end <= task.to) && !(start <= task.start && end >= task.end));
}

export function cutRange(text, start, end) {
  // Dragging across a bracket can include it in the DOM range.
  const task = closedBackgrounds(text).find(t => start >= t.start && end <= t.end &&
    start < t.to && end > t.from && (start > t.start || end < t.end));
  return task ? [Math.max(start, task.from), Math.min(end, task.to)] : [start, end];
}

// The words of text[start, end) without the shells of the given tasks.
export function withoutShells(text, tasks, start = 0, end = text.length) {
  let out = '', cursor = start;
  for (const task of tasks) {
    for (const [from, to] of [[task.start, task.from], [task.to, task.end]]) {
      if (from > cursor) out += text.slice(cursor, Math.min(from, end));
      cursor = Math.max(cursor, to);
    }
  }
  return out + text.slice(cursor, Math.max(cursor, end));
}

// Copying part of a task takes only its words; a task selected as a whole keeps its shell so pasting restores it.
export function copiedText(text, start, end) {
  const partial = closedBackgrounds(text).filter(task =>
    task.end > start && task.start < end && (start > task.start || end < task.end));
  return withoutShells(text, partial, start, end);
}

// null protects the shell, a collapsed range leaves deletion to the browser.
export function deletionRange(text, start, end, type) {
  if (start === end) {
    const backward = type.endsWith('Backward');
    for (const task of closedBackgrounds(text)) {
      if (start === (backward ? task.from : task.to)) return null;
      if (start === (backward ? task.end : task.start)) return [task.start, task.end];
    }
    const target = backward ? start - 1 : start;
    if (text[target] === '\n' && (type === 'deleteContentBackward' || type === 'deleteContentForward')) {
      return [target, target + 1];
    }
    for (const match of text.matchAll(inlineTokenPattern)) {
      const right = match.index + match[0].length;
      if (match.index <= target && target < right) return [match.index, right];
    }
  } else {
    for (const match of text.matchAll(inlineTokenPattern)) {
      const right = match.index + match[0].length;
      if (start < right && end > match.index) {
        start = Math.min(start, match.index);
        end = Math.max(end, right);
      }
    }
  }
  return [start, end];
}
