// Own composer focus as one interaction lifecycle, including controls rendered
// outside the composer. Business handlers only open/close their existing UI.
export function createComposerFocus({ input, root, surfaces = [] }) {
  const document = input.ownerDocument;
  const window = document.defaultView;
  let caret = [input.value.length, input.value.length];
  let pending = false;
  let frame = null;
  const visible = element => element?.isConnected && !element.closest('.hidden, [hidden]');
  const owns = element => element && (root.contains(element) || surfaces.some(surface => surface.contains(element)));
  const editing = element => element !== input && element?.matches('input:not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable=true]') && visible(element);

  function remember() {
    if (document.activeElement === input) caret = [input.selectionStart, input.selectionEnd];
  }
  function focus({ end = false } = {}) {
    if (!visible(input) || input.disabled || document.querySelector('.modal:not(.hidden):not([hidden])')) return;
    const length = input.value.length;
    const range = end ? [length, length] : caret.map(position => Math.min(position, length));
    input.focus({ preventScroll: true });
    input.setSelectionRange(...range);
    caret = range;
  }
  function settle() {
    window.cancelAnimationFrame(frame);
    frame = window.requestAnimationFrame(() => {
      frame = null;
      if (!pending || surfaces.some(visible) || editing(document.activeElement)) return;
      const active = document.activeElement;
      if (active === input) { pending = false; return; }
      // A click elsewhere or a new dialog owns focus until the user returns.
      if (active !== document.body && !owns(active)) { pending = false; return; }
      pending = false;
      focus();
    });
  }
  function begin(event) {
    const target = event.target;
    if (target === input || input.contains(target)) { pending = false; return; }
    if (!owns(target)) { pending = false; return; }
    pending = true;
  }
  function click(event) {
    if (!owns(event.target) || input.contains(event.target)) return;
    pending = true;
    settle();
  }
  function keydown(event) {
    if (event.key === 'Tab') { pending = false; return; }
    if (input.contains(event.target)) { pending = false; return; }
    if (owns(event.target) && ['Enter', 'Escape'].includes(event.key)) {
      pending = true;
      settle();
    }
  }
  function focusout(event) {
    if (pending && event.target !== input && owns(event.target)) settle();
  }
  const observer = new window.MutationObserver(() => { if (pending) settle(); });
  // Watch only visibility transitions of registered editors/popovers, never
  // transcript mutations or every class change in the application.
  for (const surface of surfaces) observer.observe(surface, { attributes: true, attributeFilter: ['class', 'hidden'] });
  document.addEventListener('selectionchange', remember);
  input.addEventListener('input', remember);
  document.addEventListener('pointerdown', begin, true);
  document.addEventListener('click', click, true);
  document.addEventListener('keydown', keydown, true);
  document.addEventListener('focusout', focusout, true);

  return {
    focus: () => window.requestAnimationFrame(() => focus({ end: true })),
    destroy() {
      observer.disconnect();
      window.cancelAnimationFrame(frame);
      document.removeEventListener('selectionchange', remember);
      input.removeEventListener('input', remember);
      document.removeEventListener('pointerdown', begin, true);
      document.removeEventListener('click', click, true);
      document.removeEventListener('keydown', keydown, true);
      document.removeEventListener('focusout', focusout, true);
    },
  };
}
