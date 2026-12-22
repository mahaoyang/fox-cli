import { writePromptClipboard } from '../composer/prompt-clipboard.js';

// Copying chips out of the transcript or history preview.
export function bindTranscriptCopy({ roots = '.messages, #history-preview-messages', doc = document, quietMode = () => false } = {}) {
  doc.addEventListener('copy', event => {
    const selection = doc.getSelection?.();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0), host = range.commonAncestorContainer;
    const ancestor = host.nodeType === 1 ? host : host.parentElement;
    if (!ancestor?.closest(roots)) return;
    const quiet = quietMode();
    const stepSelector = quiet === 'fold'
      ? '.tool-card:not([open]), .thought-card:not([open]), .quiet-hidden, .quiet-more'
      : '.tool-card, .thought-card, .quiet-hidden, .quiet-more';
    if (quiet && ancestor.closest(stepSelector)) {
      event.preventDefault();
      return;
    }
    // A selection ending on the last collapsed title misses its hidden siblings.
    const copy = range.cloneRange();
    const end = copy.endContainer;
    const endElement = end.nodeType === 1 ? end : end.parentElement;
    const label = endElement.closest('.output-fold-label');
    const fold = endElement.closest('details.output-fold:not([open])');
    const hint = fold?.querySelector(':scope > summary .output-expand-hint')?.firstChild;
    const coversHint = hint && copy.comparePoint(hint, 0) === 0 && copy.comparePoint(hint, hint.length) === 0;
    if (fold && (coversHint || (label && end === label.lastChild && copy.endOffset === label.textContent.length))) {
      copy.setEndAfter(fold);
    }
    const fragment = copy.cloneContents();
    const omitted = !quiet ? [] : fragment.querySelectorAll(stepSelector);
    for (const node of omitted) node.remove();
    // Expand only the detached copy so the transcript keeps its scroll and disclosure state.
    const folded = fragment.querySelectorAll('details:not([open])');
    if (!coversHint && !omitted.length && !folded.length && !fragment.querySelector('.prompt-file[data-token]')) return;
    for (const detail of folded) detail.open = true;
    fragment.querySelectorAll('.output-expand-hint').forEach(node => node.remove());
    for (const chip of fragment.querySelectorAll('.prompt-file[data-token]')) chip.replaceWith(doc.createTextNode(chip.dataset.copyText || chip.dataset.token));
    // innerText needs a rendered element to keep the original line breaks.
    const holder = doc.createElement('div');
    holder.style.cssText = 'position:fixed;left:-99999px;top:0;white-space:pre-wrap;';
    holder.append(fragment); doc.body.append(holder);
    const tokenText = holder.innerText; holder.remove();
    const context = ancestor.closest('[data-session-context]');
    event.preventDefault(); writePromptClipboard(event.clipboardData, tokenText, context?.dataset.sessionContext);
  });
}
