import { previewMessages } from '../../../shared/policies/history-preview.js';
import { transcriptKey } from './transcript-key.js';

// Hidden steps cost no height but still cost DOM nodes.
const MAX_MESSAGES = 720;
export const isProcess = message => message?.role === 'tool' || message?.role === 'thought';

function measure(messages, end, budget, { columns, quiet }) {
  let rows = 0, index = Math.min(end, messages.length);
  const floor = Math.max(0, index - MAX_MESSAGES);
  while (index > floor && rows < budget) {
    const message = messages[--index];
    if (isProcess(message)) {
      if (quiet !== 'hide' && !(quiet && isProcess(messages[index + 1]))) rows += 2;
      continue;
    }
    rows += 2;
    for (const line of String(message.text || message.output || message.input || '').split('\n')) {
      rows += Math.max(1, Math.ceil(line.length / columns));
      if (rows >= budget) break;
    }
  }
  return { index, rows };
}

// Network reads and local rendering use the same estimate. Keep a slightly
// larger local window so scrolling can reveal already loaded messages.
export function transcriptView(height, width, quiet = false) {
  const view = { columns: Math.max(25, Math.floor(width / 8)), quiet };
  const lines = Math.ceil(height / 22);
  const target = Math.max(40, Math.ceil(height / 22 * 2.5));
  const coversView = messages => measure(messages, messages.length, target, view).rows >= target;
  return {
    coversView, ...view, initial: Math.max(60, Math.min(150, lines * 3)), more: Math.max(60, lines * 2),
    filled(events) {
      return coversView(previewMessages(events, { includeToolDetails: false }));
    },
  };
}

export function createTranscriptWindow() {
  let source, list, mode, start = 0, hadMessages = false;
  return {
    range(messages, view, owner = messages, anchorKey) {
      const reset = owner !== source || !hadMessages || start >= messages.length;
      // A replacement or a mode change can leave too little visible after the old start.
      if (reset || list !== messages || mode !== view.quiet) {
        const next = measure(messages, messages.length, view.initial, view).index;
        // At the bottom, switching back to visible steps can discard a much larger hidden window.
        start = reset || (mode !== view.quiet && anchorKey == null) ? next : Math.min(start, next);
      }
      source = owner; list = messages; mode = view.quiet;
      hadMessages = messages.length > 0;
      if (anchorKey != null) {
        const anchor = messages.findIndex((message, index) => transcriptKey(message, index) === anchorKey);
        if (anchor >= 0) start = Math.min(start, anchor);
      }
      return start;
    },
    more(messages, view) {
      start = measure(messages, start, view.more, view).index;
      return start;
    },
  };
}
