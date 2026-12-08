// Fullscreen owns its viewport; dragging never changes graph coordinates.
export function createStorybookViewport(panel, lines) {
  const scroll = panel.querySelector('.flow-scroll');
  let drag, suppressClick = false, previous;
  const active = () => document.fullscreenElement === panel;
  function center() {
    const main = panel.querySelector('.story-main');
    if (!main) return;
    const box = main.getBoundingClientRect(), view = scroll.getBoundingClientRect();
    scroll.scrollLeft += box.left + box.width / 2 - view.left - scroll.clientWidth / 2;
  }
  document.addEventListener('fullscreenchange', () => {
    drag = null;
    scroll.classList.remove('is-panning');
    if (active()) {
      previous = { left: scroll.scrollLeft, top: scroll.scrollTop };
      requestAnimationFrame(() => { center(); lines(); });
    } else if (previous) {
      scroll.scrollLeft = previous.left;
      scroll.scrollTop = previous.top;
      previous = null;
    }
  });
  scroll.addEventListener('pointerdown', event => {
    if (!active() || event.button !== 0 || event.target.closest('textarea,input,select,[contenteditable],dialog')) return;
    suppressClick = false;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: scroll.scrollLeft, top: scroll.scrollTop, moved: false };
  });
  scroll.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;
    scroll.setPointerCapture(event.pointerId);
    scroll.classList.add('is-panning');
    scroll.scrollLeft = drag.left - dx;
    scroll.scrollTop = drag.top - dy;
    event.preventDefault();
  });
  const finish = event => {
    if (!drag || drag.id !== event.pointerId) return;
    suppressClick = drag.moved;
    drag = null;
    scroll.classList.remove('is-panning');
    if (scroll.hasPointerCapture(event.pointerId)) scroll.releasePointerCapture(event.pointerId);
  };
  scroll.addEventListener('pointerup', finish);
  scroll.addEventListener('pointercancel', finish);
  scroll.addEventListener('dragstart', event => { if (active()) event.preventDefault(); });
  scroll.addEventListener('click', event => {
    if (!suppressClick) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
}
