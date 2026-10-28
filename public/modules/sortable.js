// Keep drag mechanics in the dedicated sortable library. The app only owns
// persistence, while list markup and click behavior stay in app.js.
export function bindSortable(listSelector, itemSelector, onCommit) {
  const list = document.querySelector(listSelector);
  const Sortable = window.Sortable;
  if (!list || !Sortable) return;

  Sortable.create(list, {
    draggable: itemSelector,
    handle: '.sort-handle',
    animation: 180,
    easing: 'cubic-bezier(.2,.75,.25,1)',
    // Use the item's midpoint as the insertion boundary. Inverted swap zones
    // only activate near row edges and made the placeholder feel hard to place.
    swapThreshold: 0.5,
    invertSwap: false,
    forceFallback: true,
    fallbackOnBody: true,
    fallbackTolerance: 3,
    delay: 120,
    delayOnTouchOnly: true,
    touchStartThreshold: 4,
    ghostClass: 'sortable-ghost',
    chosenClass: 'sortable-chosen',
    dragClass: 'sortable-drag',
    onEnd(event) {
      if (event.oldIndex === event.newIndex) return;
      const ids = [...list.querySelectorAll(itemSelector)].map(item => item.dataset.id || item.dataset.session);
      Promise.resolve().then(() => onCommit(ids)).catch(error => console.error('排序保存失败', error));
    }
  });
}
