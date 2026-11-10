// Body snapshots only: projected annotations have their own resource lifecycle.
const HISTORY_LIMIT = 100;
const HISTORY_BYTES = 2 * 1024 * 1024;

export function createPromptUndo() {
  let entries = [];
  let index = -1;

  function reset(text) {
    entries = [{ text, caret: [text.length, text.length] }];
    index = 0;
  }

  function rememberSelection(text, caret) {
    if (entries[index]?.text === text) entries[index].caret = [...caret];
  }

  function record(text, caret) {
    if (entries[index]?.text === text) return;
    entries.splice(index + 1);
    entries.push({ text, caret: [...caret] });
    let bytes = entries.reduce((total, entry) => total + entry.text.length * 2, 0);
    // Evict old snapshots without truncating the current draft.
    while (entries.length > 1 && (entries.length > HISTORY_LIMIT || bytes > HISTORY_BYTES)) {
      bytes -= entries.shift().text.length * 2;
    }
    index = entries.length - 1;
  }

  function move(redo) {
    const next = index + (redo ? 1 : -1);
    if (next < 0 || next >= entries.length) return null;
    index = next;
    const entry = entries[index];
    return { text: entry.text, caret: [...entry.caret] };
  }

  return { reset, rememberSelection, record, move };
}
