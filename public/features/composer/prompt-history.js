// Preview history separately: browsing must never replace or persist the current draft.
export function createPromptHistory({ input, entries, scope, confirm, preview, singleLine = () => {
  if (/[\r\n]/.test(input.value)) return false;
  const range = document.createRange(); range.selectNodeContents(input);
  const rows = new Set([...range.getClientRects()].filter(rect => rect.height > 0).map(rect => Math.round(rect.top)));
  return rows.size <= 1;
} }) {
  let choices = null, index = 0, key;
  function close() { choices = null; preview(null); }
  function accept() {
    if (!choices || key !== scope()) { close(); return; }
    const text = choices[index]; close(); confirm(text);
  }
  function handle(event) {
    if (choices && key !== scope()) close();
    if (event.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
    if (choices && event.key === 'Enter') {
      accept();
    } else if (choices && event.key === 'Escape') close();
    else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      if (!choices) {
        if (event.key !== 'ArrowUp' || !singleLine() || input.selectionStart !== input.selectionEnd) return false;
        choices = entries().filter(text => typeof text === 'string' && text.trim());
        if (!choices.length) { choices = null; return false; }
        key = scope(); index = choices.length;
      }
      index = Math.max(0, index + (event.key === 'ArrowUp' ? -1 : 1));
      if (index >= choices.length) close(); else preview(choices[index]);
    } else { if (choices) close(); return false; }
    event.preventDefault(); event.stopImmediatePropagation(); return true;
  }
  input.addEventListener('blur', close);
  input.addEventListener('pointerdown', close);
  input.addEventListener('input', close);
  input.addEventListener('promptchange', close);
  input.addEventListener('compositionstart', close);
  return { handle, close, accept };
}
