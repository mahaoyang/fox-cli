import { enhanceTranscript, renderTranscriptMessage, toolPresentation } from './transcript.js';

// Streaming must leave the live summary attached between pointerdown and click.
// The browser owns open, focus and selection. Only patch the changing content.
function updateText(node, text) {
  if (node.textContent === text) return;
  const child = node.firstChild;
  if (child?.nodeType === Node.TEXT_NODE && !child.nextSibling && text.startsWith(child.data)) {
    child.appendData(text.slice(child.length));
  } else node.textContent = text;
}

function updateTool(card, message) {
  const { label, raw, input, status, statusLabel } = toolPresentation(message);
  const summary = card.firstElementChild;
  if (summary.title !== raw) summary.title = raw;
  updateText(summary.querySelector('.tool-title'), label);
  const badge = summary.querySelector('.tool-status');
  if (badge.dataset.status !== status) badge.dataset.status = status;
  updateText(badge, statusLabel);
  // Large tool outputs are plain text. Never serialize and reparse them as HTML.
  function updatePre(selector, text, isInput) {
    let pre = card.querySelector(selector);
    if (!text) return pre?.remove();
    if (!pre) {
      pre = document.createElement('pre');
      if (isInput) {
        pre.className = 'tool-input';
        summary.after(pre);
      } else card.append(pre);
    }
    updateText(pre, String(text));
  }
  updatePre('pre.tool-input', input, true);
  updatePre('pre:not(.tool-input)', message.output, false);
}

function updateBlock(current, next) {
  if (current.isEqualNode(next)) return;
  // Preserve a selection in a growing paragraph and folds inside quotes/lists.
  if (current.nodeType === Node.ELEMENT_NODE && current.cloneNode(false).isEqualNode(next.cloneNode(false))) {
    if (current.matches('pre') || current.querySelector('details.output-fold')) return updateBlocks(current, next);
    if (!current.childElementCount && !next.childElementCount) return updateText(current, next.textContent);
  }
  current.replaceWith(next);
}

// Match folds by ID even when earlier Markdown gains or loses blocks.
// Everything else follows document order. Never detach a retained summary.
function updateBlocks(output, next) {
  const folds = new Map([...output.querySelectorAll(':scope > details.output-fold')]
    .map(node => [node.dataset.detail, node]));
  let current = output.firstChild;
  function discardUntil(stop) {
    while (current && current !== stop) {
      const obsolete = current;
      current = current.nextSibling;
      obsolete.remove();
    }
  }
  for (const block of [...next.childNodes]) {
    const fold = folds.get(block.dataset?.detail);
    if (fold?.parentNode === output) {
      discardUntil(fold);
      updateText(fold.querySelector('.output-fold-label'), block.querySelector('.output-fold-label').textContent);
      updateBlocks(fold.lastElementChild, block.lastElementChild);
      current = fold.nextSibling;
    } else if (!current || current.matches?.('details.output-fold')) {
      output.insertBefore(block, current);
    } else {
      const previous = current;
      current = current.nextSibling;
      updateBlock(previous, block);
    }
  }
  discardUntil(null);
}

function elementFromHTML(html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  return template.content.firstElementChild;
}

// Row identity belongs to the renderer. This module owns the DOM inside a row.
export function updateTranscriptRow(row, message, index, options) {
  if (row && message.role === 'tool') {
    updateTool(row, message);
    return row;
  }
  const next = elementFromHTML(renderTranscriptMessage(message, index, options));
  enhanceTranscript(next, index, options.openDetails);
  if (!row || !['thought', 'assistant'].includes(message.role)) return next;
  if (message.role === 'assistant' && !row.firstElementChild.isEqualNode(next.firstElementChild)) {
    row.firstElementChild.replaceWith(next.firstElementChild);
  }
  updateBlocks(row.lastElementChild, next.lastElementChild);
  return row;
}

export function updatePendingRow(previous, html) {
  if (previous?.html === html) return previous;
  const next = elementFromHTML(html);
  const node = previous?.node;
  if (!node?.hasAttribute('data-live-status') || !next.hasAttribute('data-live-status')) {
    node?.remove();
    return { node: next, html };
  }
  node.dataset.liveStatus = next.dataset.liveStatus;
  node.setAttribute('aria-label', next.getAttribute('aria-label'));
  updateBlocks(node.querySelector('.reply-activity-label'), next.querySelector('.reply-activity-label'));
  const tail = row => row.querySelector('.reply-tail') || row.querySelector('.receiving-text');
  updateBlocks(tail(node), tail(next));
  return { node, html };
}
