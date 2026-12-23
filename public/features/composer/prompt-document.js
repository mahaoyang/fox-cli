// Maps editable DOM to body text and offsets. Annotation projections are excluded.
function readPromptNode(node, placeholder) {
  if (node === placeholder) return '';
  if (node.nodeType === 3) return node.data;
  if (node.dataset?.annotationProjection) return '';
  if (node.dataset?.token) return node.dataset.token;
  if (node.dataset?.editorEnd) return '';
  if (node.nodeName === 'BR') return '\n';
  return [...node.childNodes].map(child => readPromptNode(child, placeholder)).join('');
}

// Typing in an initially empty line-start span can leave multiple text nodes.
function lineStartPoint(node, remain) {
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const child = walker.currentNode;
    if (remain <= child.length) return [child, remain];
    remain -= child.length;
  }
  return [node, node.childNodes.length];
}

export function createPromptDocument(input) {
  // Native editing can leave an unmarked caret BR at the end, including after
  // deleting all text or an attachment. Real editor line breaks are text nodes.
  function placeholder() {
    const nodes = [...input.childNodes].filter(node =>
      !node.dataset?.annotationProjection && !node.dataset?.editorEnd &&
      !(node.nodeType === 3 && !node.data));
    const last = nodes.at(-1);
    return last?.nodeName === 'BR' ? last : null;
  }
  const value = () => readPromptNode(input, placeholder());

  // Read native edits once. Inline controls must match the draft by offset,
  // not just by count (typing a closing bracket can move a task boundary).
  function snapshot() {
    const ignored = placeholder();
    const tokens = [];
    let text = '';
    for (const node of input.childNodes) {
      if (node.dataset?.token) tokens.push({ start: text.length, node });
      text += readPromptNode(node, ignored);
    }
    return { text, tokens };
  }

  // Walk preceding siblings without cloning file chips, SVGs or annotation cards.
  function offset(node, pos, ignored) {
    let length = node.nodeType === Node.TEXT_NODE ? pos : 0;
    if (node.nodeType !== Node.TEXT_NODE) {
      for (let i = 0; i < pos; i++) length += readPromptNode(node.childNodes[i], ignored).length;
    }
    while (node !== input) {
      if (node.dataset?.annotationProjection) length = 0;
      if (node.dataset?.token) length = node.dataset.token.length;
      for (let prev = node.previousSibling; prev; prev = prev.previousSibling) {
        length += readPromptNode(prev, ignored).length;
      }
      node = node.parentNode;
    }
    return length;
  }

  function selection() {
    const selected = window.getSelection();
    if (!selected.rangeCount || !input.contains(selected.anchorNode) || !input.contains(selected.focusNode)) {
      const end = value().length;
      return [end, end];
    }
    const range = selected.getRangeAt(0);
    const ignored = placeholder();
    const start = offset(range.startContainer, range.startOffset, ignored);
    return [start, range.collapsed ? start : offset(range.endContainer, range.endOffset, ignored)];
  }
  function point(pos) {
    let remain = Math.max(0, pos);
    const ignored = placeholder();
    for (const [index, node] of input.childNodes.entries()) {
      const n = readPromptNode(node, ignored).length;
      if (remain <= n) {
        if (remain === n && node.nextSibling?.classList?.contains('prompt-line-start')) {
          return [node.nextSibling, 0];
        }
        if (node.classList?.contains('prompt-line-start')) {
          return lineStartPoint(node, remain);
        }
        if (node.nodeType === 3) return [node, remain];
        return [input, index + (remain > 0 ? 1 : 0)];
      }
      remain -= n;
    }
    return [input, input.childNodes.length];
  }
  function setSelection(start, end = start) {
    const range = document.createRange();
    range.setStart(...point(start));
    if (start === end) range.collapse(true);
    else range.setEnd(...point(end));
    const selected = window.getSelection();
    selected.removeAllRanges();
    selected.addRange(range);
  }
  return { value, snapshot, selection, setSelection };
}
