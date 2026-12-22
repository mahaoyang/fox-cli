// Keep drag mechanics in the dedicated sortable library. The app only owns
// persistence, while list markup and click behavior stay in app.js.
export function bindSortable(listSelector, itemSelector, onCommit, { filter = 'input', idOf = item => item.dataset.id || item.dataset.session || item.dataset.key, onSettled } = {}) {
  const list = document.querySelector(listSelector);
  const Sortable = window.Sortable;
  if (!list || !Sortable) return;

  // Rows are their own drag target. Swallow the click that ends a drag before
  // the row's selection handler runs.
  let dragging = false;
  let releaseTimer;
  list.addEventListener('click', event => {
    if (!dragging) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  return Sortable.create(list, {
    draggable: itemSelector,
    animation: 180,
    easing: 'cubic-bezier(.2,.75,.25,1)',
    // Use the item's midpoint as the insertion boundary. Inverted swap zones
    // only activate near row edges and made the placeholder feel hard to place.
    swapThreshold: 0.5,
    invertSwap: false,
    forceFallback: true,
    fallbackOnBody: true,
    fallbackTolerance: 6,
    // On touch screens a short hold starts the drag, so swiping still scrolls the list.
    delay: 180,
    delayOnTouchOnly: true,
    filter,
    preventOnFilter: false,
    touchStartThreshold: 4,
    ghostClass: 'sortable-ghost',
    chosenClass: 'sortable-chosen',
    dragClass: 'sortable-drag',
    onStart() {
      clearTimeout(releaseTimer);
      dragging = true;
    },
    onEnd(event) {
      // Keep the release click from selecting the row, including no-op drops.
      releaseTimer = setTimeout(() => { dragging = false; }, 0);
      if (event.oldIndex === event.newIndex) {
        onSettled?.();
        return;
      }
      const ids = [...list.querySelectorAll(itemSelector)].map(idOf);
      Promise.resolve()
        .then(() => onCommit(ids))
        .catch(error => console.error('排序保存失败', error))
        .finally(() => onSettled?.());
    }
  });
}
