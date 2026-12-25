import { fadeOutTiming, prefersReducedMotion } from '../../ui/motion.js';
// Hands the transcript over when another session opens: the old rows drift off and fade, then the new ones follow
// from the opposite side. Only whole boxes move, so row positions inside the live box stay exact for scroll anchors.
// The new rows wait until the old ones are gone: two texts over each other read as a double image.
const enterDelayMs = fadeOutTiming.duration, enterMs = 280;

export function createSessionMotion(box) {
  let ghost, departure, entrance, pending = null;

  // Call while the old rows are still in the box. `direction` is where the selection moved: 1 down, -1 up,
  // 0 without a direction, null to switch at once.
  function leave(direction) {
    // An interrupted entrance leaves from the state it had reached.
    const { opacity, translate } = getComputedStyle(box);
    entrance?.cancel();
    entrance = null;
    pending = null;
    if (direction == null || prefersReducedMotion() || document.hidden) { ghost?.remove(); return; }
    pending = { direction };
    const view = box.getBoundingClientRect();
    const rows = [...box.children].filter(node => !node.hasAttribute('data-transcript-tail'));
    const seen = node => {
      const { top, bottom, height } = node.getBoundingClientRect();
      return height && bottom > view.top && top < view.bottom;
    };
    const first = rows.findIndex(seen);
    // Nothing to replace, as when passing through a session that is still loading.
    if (first < 0) return;
    const visible = rows.slice(first, rows.findLastIndex(seen) + 1);
    const top = visible[0].getBoundingClientRect().top - view.top;
    ghost?.remove();
    // The renderer discards these rows anyway, so move the few on screen instead of copying them.
    const layer = ghost = document.createElement('div');
    layer.className = 'messages is-leaving';
    layer.inert = true;
    layer.setAttribute('aria-hidden', 'true');
    Object.assign(layer.style, { left: `${box.offsetLeft}px`, top: `${box.offsetTop}px`, width: `${box.clientWidth}px`, height: `${box.clientHeight}px` });
    layer.style.setProperty('--top-fade', getComputedStyle(box).getPropertyValue('--top-fade'));
    visible[0].style.marginTop = `${top}px`;
    layer.append(...visible);
    box.after(layer);
    const drift = departure = layer.animate([{ opacity, translate }, { opacity: 0, translate: `0 ${direction * -8}px` }],
      { ...fadeOutTiming, fill: 'forwards' });
    drift.onfinish = () => {
      layer.remove();
      if (ghost === layer) ghost = null;
    };
  }

  // Call after every render. History that is still loading leaves the box empty, so this waits for content.
  function enter() {
    if (!pending || !box.querySelector('[data-message-key], .empty-chat')) return;
    const { direction } = pending;
    pending = null;
    // Count from what the old rows have shown: a slow render delays their first frame too.
    const delay = ghost ? Math.max(0, enterDelayMs - (departure.currentTime ?? 0)) : 0;
    // Opacity rises evenly. On an ease-out curve like the drift it would be opaque within a few frames.
    entrance = box.animate([
      { offset: 0, translate: `0 ${direction * 14}px`, easing: 'ease-out' },
      { offset: 0, opacity: 0, easing: 'linear' },
      { offset: .85, opacity: 1 },
      { offset: 1, translate: '0 0' },
    ], { duration: enterMs, delay, fill: 'backwards' });
  }
  return { leave, enter };
}
