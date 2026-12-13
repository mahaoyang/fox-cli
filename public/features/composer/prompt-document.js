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
  const read = node => readPromptNode(node, placeholder());
  const value = () => read(input);
  function offset(node, pos) {
    if (!input.contains(node) && node !== input) return value().length;
    const range = document.createRange();
    range.setStart(input, 0);
    range.setEnd(node, pos);
    return Math.min(readPromptNode(range.cloneContents()).length, value().length);
  }
  function selection() {
    const selected = window.getSelection();
    if (!selected.rangeCount || !input.contains(selected.anchorNode) || !input.contains(selected.focusNode)) {
      const end = value().length;
      return [end, end];
    }
    const start = offset(selected.anchorNode, selected.anchorOffset);
    const end = offset(selected.focusNode, selected.focusOffset);
    return [Math.min(start, end), Math.max(start, end)];
  }
  function point(pos) {
    let remain = Math.max(0, pos);
    const ignored = placeholder();
    for (const [index, node] of input.childNodes.entries()) {
      const n = readPromptNode(node, ignored).length;
      if (remain <= n) {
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
    range.setEnd(...point(end));
    const selected = window.getSelection();
    selected.removeAllRanges();
    selected.addRange(range);
  }
  return { value, selection, setSelection, point };
}
