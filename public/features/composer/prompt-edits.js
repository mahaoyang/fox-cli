import { inlineTokenPattern } from '../../../shared/contracts/attachment.js';
import { backgroundPrefix, parseBackgrounds } from '../../../shared/policies/background-request.js';

// All offsets refer to the serialized draft, including delimiters and attachment tokens.
export function backgroundInsertion(text, start, end) {
  if (parseBackgrounds(text).some(task => task.closed && start < task.end && end > task.start)) return null;
  return {
    text: backgroundPrefix + text.slice(start, end) + '】',
    caret: start === end ? start + backgroundPrefix.length : undefined,
  };
}

// A selection may replace a task body or whole tasks, never half a shell.
export function splitsTask(text, start, end) {
  return start !== end && parseBackgrounds(text).some(task =>
    task.closed && start < task.end && end > task.start &&
    !(start >= task.from && end <= task.to) && !(start <= task.start && end >= task.end));
}

export function cutRange(text, start, end) {
  // Dragging across a bracket can include it in the DOM range.
  const task = parseBackgrounds(text).find(t => t.closed && start >= t.start && end <= t.end &&
    start < t.to && end > t.from && (start > t.start || end < t.end));
  return task ? [Math.max(start, task.from), Math.min(end, task.to)] : [start, end];
}

// null protects the shell, a collapsed range leaves deletion to the browser.
export function deletionRange(text, start, end, type) {
  if (start === end) {
    const backward = type.endsWith('Backward');
    for (const task of parseBackgrounds(text)) {
      if (!task.closed) continue;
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
