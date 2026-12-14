// Capture up/down while a model picker is open, including when focus is still in the composer.
const ITEMS = '[data-model-pick], [data-model-toggle]';
export function bindModelKeyboard(surface, root = document) {
  root.addEventListener('keydown', event => {
    if (surface.classList.contains('hidden') || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.isComposing) return;
    const focused = root.activeElement;
    const buttons = [...surface.querySelectorAll(ITEMS)].filter(button => !button.disabled);
    if (!buttons.length) return;
    let index = buttons.indexOf(focused);
    if (index < 0) index = buttons.findIndex(button => button.getAttribute('aria-pressed') === 'true');
    const step = event.key === 'ArrowUp' ? -1 : 1;
    index = index < 0 ? (step > 0 ? 0 : buttons.length - 1) : Math.max(0, Math.min(buttons.length - 1, index + step));
    buttons[index].focus({ preventScroll: true });
    buttons[index].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, true);
}
