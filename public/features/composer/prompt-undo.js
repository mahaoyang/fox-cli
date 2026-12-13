// History stores opaque annotation IDs. Content and lifetime belong to the resource.
const HISTORY_LIMIT = 100;
const HISTORY_BYTES = 2 * 1024 * 1024;
const size = entry => (entry.text.length + entry.annotations.reduce((total, id) => total + id.length, 0)) * 2;

export function createPromptUndo(retain = () => {}) {
  let entries = [];
  let index = -1;

  function reset(text, annotations = []) {
    entries = [{ text, caret: [text.length, text.length], annotations: [...annotations] }];
    index = 0;
    retainReferences();
  }

  function rememberSelection(text, caret) {
    if (entries[index]?.text === text) entries[index].caret = [...caret];
  }

  function record(text, caret, annotations = []) {
    if (entries[index]?.text === text && JSON.stringify(entries[index]?.annotations) === JSON.stringify(annotations)) return;
    entries.splice(index + 1);
    entries.push({ text, caret: [...caret], annotations: [...annotations] });
    let bytes = entries.reduce((total, entry) => total + size(entry), 0);
    // Evict old snapshots without truncating the current draft.
    while (entries.length > 1 && (entries.length > HISTORY_LIMIT || bytes > HISTORY_BYTES)) {
      bytes -= size(entries.shift());
    }
    index = entries.length - 1;
    retainReferences();
  }

  function retainReferences() {
    retain([...new Set(entries.flatMap(entry => entry.annotations))]);
  }

  // Upload completion is not a user edit. Undo must never revive a pending token.
  function settleAttachment(token, replacement) {
    for (const entry of entries) {
      if (!entry.text.includes(token)) continue;
      entry.caret = entry.caret.map(pos => entry.text.slice(0, pos).replaceAll(token, () => replacement).length);
      entry.text = entry.text.replaceAll(token, () => replacement);
    }
  }

  function move(redo) {
    const next = index + (redo ? 1 : -1);
    if (next < 0 || next >= entries.length) return null;
    index = next;
    const entry = entries[index];
    return { text: entry.text, caret: [...entry.caret], annotations: [...entry.annotations] };
  }

  return { reset, rememberSelection, record, move, settleAttachment };
}
