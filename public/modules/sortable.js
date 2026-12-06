// Keep drag mechanics in the dedicated sortable library. The app only owns
// persistence, while list markup and click behavior stay in app.js.
export function bindSortable(listSelector, itemSelector, onCommit, { handle = '.sort-handle', idOf = item => item.dataset.id || item.dataset.session || item.dataset.key, onSettled } = {}) {
  const list = document.querySelector(listSelector);
  const Sortable = window.Sortable;
  if (!list || !Sortable) return;

  // A handle is an independent pointer target inside the selection button.
  // Stop its click in capture phase, before the row's selection handler runs.
  let dragging = false;
  let releaseTimer;
  list.addEventListener('click', event => {
    if (!dragging && !(handle && event.target.closest(handle))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  Sortable.create(list, {
    draggable: itemSelector,
    ...(handle ? { handle } : {}),
    animation: 180,
    easing: 'cubic-bezier(.2,.75,.25,1)',
    // Use the item's midpoint as the insertion boundary. Inverted swap zones
    // only activate near row edges and made the placeholder feel hard to place.
    swapThreshold: 0.5,
    invertSwap: false,
    forceFallback: true,
    fallbackOnBody: true,
    fallbackTolerance: 6,
    delay: handle ? 120 : 0,
    delayOnTouchOnly: true,
    filter: '.tab-close, input',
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
