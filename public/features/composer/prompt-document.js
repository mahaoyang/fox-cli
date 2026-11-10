// Maps editable DOM to body text and offsets. Annotation projections are excluded.
function readPromptNode(node) {
  if (node.nodeType === 3) return node.data;
  if (node.dataset?.annotationProjection) return '';
  if (node.dataset?.token) return node.dataset.token;
  if (node.dataset?.editorEnd) return '';
  if (node.nodeName === 'BR') return '\n';
  return [...node.childNodes].map(readPromptNode).join('');
}

export function createPromptDocument(input) {
  const value = () => [...input.childNodes].map(readPromptNode).join('');
  function offset(node, pos) {
    if (!input.contains(node) && node !== input) return value().length;
    const range = document.createRange();
    range.setStart(input, 0);
    range.setEnd(node, pos);
    return readPromptNode(range.cloneContents()).length;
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
    for (const node of input.childNodes) {
      const n = readPromptNode(node).length;
      if (remain <= n) {
        if (node.nodeType === 3) return [node, remain];
        const index = [...input.childNodes].indexOf(node);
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
  return { value, selection, setSelection };
}
