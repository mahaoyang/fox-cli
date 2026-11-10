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

// Projection updates preserve the current selection but never claim focus.
function preserveSelection(input, nodes) {
  const selection = window.getSelection();
  const active = document.activeElement;
  if (!(active === input || input.contains(active)) || !selection?.rangeCount) return () => {};
  const range = selection.getRangeAt(0);
  if (!input.contains(range.commonAncestorContainer)) return () => {};
  const markers = [];
  // Insert the end first so the start offset remains valid.
  for (const atStart of [false, true]) {
    const boundary = range.cloneRange();
    boundary.collapse(atStart);
    const card = nodes.find(node => node.contains(boundary.startContainer));
    if (card) {
      if (atStart) boundary.setStartBefore(card);
      else boundary.setStartAfter(card);
      boundary.collapse(true);
    }
    const marker = document.createComment('caret');
    boundary.insertNode(marker);
    markers.push(marker);
  }
  return () => {
    const restored = document.createRange();
    restored.setStartAfter(markers[1]);
    restored.setEndBefore(markers[0]);
    selection.removeAllRanges();
    selection.addRange(restored);
    markers.forEach(marker => marker.remove());
  };
}

export function createAnnotationProjection(input) {
  let nodes = [];
  return {
    get nodes() { return nodes; },
    get present() { return nodes.length > 0; },
    replace(next) {
      const restoreSelection = preserveSelection(input, nodes);
      const replacements = new Map(next.map(node => [node.dataset.annotationProjection, node]));
      for (const node of nodes) {
        const replacement = replacements.get(node.dataset.annotationProjection);
        if (replacement && input.contains(node)) node.replaceWith(replacement);
        else node.remove();
      }
      nodes = next;
      for (const node of nodes) if (!input.contains(node)) input.append(node);
      restoreSelection();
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
