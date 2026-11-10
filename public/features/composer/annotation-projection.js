// Owns projected card DOM only; draft state remains with the annotation resource.
function adjacentNode(range, backwards) {
  const node = range.startContainer, pos = range.startOffset;
  if (node.nodeType === 1) return node.childNodes[pos + (backwards ? -1 : 0)];
  if (backwards && pos === 0) return node.previousSibling;
  if (!backwards && pos === node.length) return node.nextSibling;
  return null;
}

function touchesAnnotation(range, card, backwards) {
  if (!range.collapsed) return range.intersectsNode(card);
  if (adjacentNode(range, backwards) === card) return true;
  // Ignore empty text nodes between the caret and the nearest projected card.
  const gap = document.createRange();
  try {
    if (backwards) { gap.setStartAfter(card); gap.setEnd(range.startContainer, range.startOffset); }
    else { gap.setStart(range.startContainer, range.startOffset); gap.setEndBefore(card); }
    return !gap.collapsed && !gap.toString() && !gap.cloneContents().querySelector('[data-annotation-projection]');
  } catch { return false; }
}

export function createAnnotationProjection(input) {
  let nodes = [];
  return {
    get nodes() { return nodes; },
    get present() { return nodes.length > 0; },
    replace(next) {
      nodes.forEach(node => node.remove());
      nodes = next;
      input.append(...nodes);
    },
    restore() {
      for (const node of nodes) if (!input.contains(node)) input.append(node);
    },
    deleteSelection(event) {
      if (!event.inputType.startsWith('delete') || !nodes.length) return false;
      const selected = window.getSelection();
      if (!selected.rangeCount) return false;
      const range = selected.getRangeAt(0);
      const cards = nodes.filter(card => touchesAnnotation(range, card, event.inputType.includes('Backward')));
      if (!cards.length) return false;
      event.preventDefault();
      if (!range.collapsed) range.deleteContents();
      for (const card of cards) card.dispatchEvent(new Event('annotationremove'));
      return true;
    }
  };
}
