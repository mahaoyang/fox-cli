// CSS owns the two-to-five-line height; this module owns overflow and caret visibility.
export function createPromptLayout(input) {
  const observer = new ResizeObserver(() => {
    const limit = parseFloat(getComputedStyle(input).maxHeight);
    // Fractional line heights can overflow before the editor reaches its cap.
    input.classList.toggle('is-height-limited', Number.isFinite(limit)
      && input.getBoundingClientRect().height >= limit - 0.05);
  });
  observer.observe(input);

  function revealCaret(text, caret) {
    if (document.activeElement !== input || caret[0] !== caret[1]) return;
    const selection = window.getSelection();
    if (!selection.rangeCount) return;
    // Rebuilt editable nodes lose native caret scrolling. Reading geometry first
    // applies natural height changes before scrolling at the five-line cap.
    const range = selection.getRangeAt(0);
    const rect = text.endsWith('\n') && caret[0] === text.length
      ? input.lastChild.getBoundingClientRect() : range.getBoundingClientRect();
    const box = input.getBoundingClientRect();
    if (!rect.height) return;
    if (rect.bottom > box.bottom) input.scrollTop += rect.bottom - box.bottom;
    else if (rect.top < box.top) input.scrollTop -= box.top - rect.top;
  }

  return { revealCaret };
}
