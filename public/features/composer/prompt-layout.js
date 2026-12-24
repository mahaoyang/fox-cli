import { prefersReducedMotion } from '../../ui/motion.js';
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

// Sending empties a tall editor at once. The freed space closes smoothly above it, so the transcript glides down
// with the composer; the editor itself keeps its natural size. Ordinary edits never move the composer this way.
export function closeSmoothly(input, send) {
  const box = input.closest('.composer-input');
  const before = box?.getBoundingClientRect().height;
  send();
  const freed = before - box?.getBoundingClientRect().height;
  if (!(freed >= 1) || prefersReducedMotion()) return;
  box.animate({ paddingTop: [`${freed}px`, '0px'] }, { duration: 200, easing: 'cubic-bezier(.2, .8, .2, 1)' });
}
