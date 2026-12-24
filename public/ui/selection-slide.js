import { prefersReducedMotion, slideTiming } from './motion.js';
// A softer start than other motion, and a little more time for a longer trip, so the eye can follow the fill.
const travelTiming = distance => ({ duration: 260 + Math.min(120, distance / 4), easing: 'cubic-bezier(.32, .72, 0, 1)' });
// Moves the fill of a selected tab from the old one to the new one. The fill is the tab's ::before.
// Where the fill is on screen right now, mid-slide included, so a quick second click carries on from there.
export function selectionRect(tab) {
  if (prefersReducedMotion() || !tab?.getClientRects().length) return null;
  const { left, top, width, height } = tab.getBoundingClientRect(), style = getComputedStyle(tab, '::before');
  const { m41, m42 } = new DOMMatrixReadOnly(style.transform === 'none' ? '' : style.transform);
  return { left: left + m41, top: top + m42, width: parseFloat(style.width) || width, height };
}

// Call after the selection changed, with the rect read before it. `view` limits the start to a scrolling list.
export function slideSelection(from, previous, tab, view) {
  // The old tab must not fade out behind the moving fill.
  for (const animation of previous?.getAnimations({ subtree: true }) || []) {
    if (animation.effect.target === previous && animation.effect.pseudoElement === '::before') animation.cancel();
  }
  if (!from || prefersReducedMotion() || !tab.getClientRects().length) return;
  const to = tab.getBoundingClientRect(), bounds = view?.getBoundingClientRect();
  // A tab scrolled out of view starts from the nearest edge.
  const top = bounds ? Math.max(bounds.top - to.height, Math.min(bounds.bottom, from.top)) : from.top;
  const x = from.left - to.left, y = top - to.top;
  if (Math.abs(x) < 1 && Math.abs(y) < 1) return;
  const start = { transform: `translate(${x}px, ${y}px)` }, end = { transform: 'none' };
  // Equal sizes stay transform-only, which keeps moving while the page is busy rendering.
  if (Math.abs(from.width - to.width) >= 1) { start.width = `${from.width}px`; end.width = `${to.width}px`; }
  tab.animate([start, end], { pseudoElement: '::before', ...travelTiming(Math.hypot(x, y)) });
}

// Keep the tab, its accessible state and its panel in sync, including programmatic navigation.
export function createTabSwitcher(tabs, { key, panel, activeClass, onSelect }) {
  const entries = tabs.map(tab => {
    const id = key(tab);
    return { tab, id, pane: panel(id) };
  });
  function select(id) {
    const next = entries.find(entry => entry.id === id);
    if (!next?.pane) return;
    const previous = tabs.find(tab => tab.classList.contains(activeClass));
    const from = previous !== next.tab && selectionRect(previous);
    const row = next.tab.parentElement;
    const before = from && row.getBoundingClientRect();
    for (const entry of entries) {
      const active = entry === next;
      entry.tab.classList.toggle(activeClass, active);
      entry.tab.setAttribute('aria-selected', String(active));
      entry.pane?.classList.toggle('hidden', !active);
    }
    onSelect(id);
    if (!from) return;
    // A centred dialog can move when the new panel changes its height.
    const after = row.getBoundingClientRect();
    from.left += after.left - before.left;
    from.top += after.top - before.top;
    slideSelection(from, previous, next.tab);
    next.pane.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }],
      { duration: 180, easing: slideTiming.easing });
  }
  for (const { tab, id } of entries) tab.addEventListener('click', () => select(id));
  return select;
}
