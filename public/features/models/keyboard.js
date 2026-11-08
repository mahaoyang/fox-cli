// Capture arrows while the picker is open, including when focus is still in the composer.
export function bindModelKeyboard(modal, root = document) {
  root.addEventListener('keydown', event => {
    if (modal.classList.contains('hidden') || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.isComposing) return;
    const models = event.key === 'ArrowUp' || event.key === 'ArrowDown';
    const focused = root.activeElement;
    const group = !models && focused?.matches('[data-effort]') ? focused.closest('.effort-options') : modal;
    const buttons = [...group.querySelectorAll(models ? '[data-model]' : '[data-effort]')].filter(button => !button.disabled);
    if (!buttons.length) return;
    let index = buttons.indexOf(focused);
    if (index < 0) index = buttons.findIndex(button => button.getAttribute('aria-pressed') === 'true');
    const step = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1;
    index = index < 0 ? (step > 0 ? 0 : buttons.length - 1) : Math.max(0, Math.min(buttons.length - 1, index + step));
    buttons[index].focus({ preventScroll: true });
    buttons[index].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, true);
}
