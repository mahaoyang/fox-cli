import { prefersReducedMotion, slideTiming } from '../../ui/motion.js';
// Opening or closing part of the transcript: layout changes once, then the rows glide from their old places and new content fades in.
// Transforms only, so a very long section costs no more than a short one.
const CONTROL = '.quiet-more, details > summary';

export function createDisclosureMotion(box, { settle } = {}) {
  let frame = 0, running = [];
  // Every row, plus what sits beside the disclosure at each level inside its own row.
  function units(control) {
    const levels = [];
    const details = control.matches('summary') ? control.parentElement : null;
    for (let node = details; node && node !== box; node = node.parentElement) levels.unshift({ parent: node, nodes: [...node.children] });
    return [{ parent: null, nodes: [...box.children] }, ...levels];
  }
  function measure(levels) {
    const origin = box.getBoundingClientRect().top, tops = new Map();
    for (const { nodes } of levels) for (const node of nodes) {
      if (!node.getClientRects().length) continue;
      const rect = node.getBoundingClientRect();
      tops.set(node, { top: rect.top - origin, height: rect.height });
    }
    return tops;
  }
  function stop() {
    cancelAnimationFrame(frame);
    frame = 0;
    for (const animation of running) animation.cancel();
    running = [];
  }
  function play(control, before) {
    stop();
    if (!box.contains(control)) return;
    settle?.();
    const levels = units(control), after = measure(levels), view = box.clientHeight;
    const onScreen = ({ top, height }) => top < view && top + height > 0;
    const moves = new Map();
    for (const { parent, nodes } of levels) for (const node of nodes) {
      const now = after.get(node), old = before.get(node);
      if (!now) continue;
      if (!old) {
        if (onScreen(now)) running.push(node.animate([{ opacity: 0 }, { opacity: 0, offset: .2 }, { opacity: 1 }], slideTiming));
        continue;
      }
      if (!onScreen(now) && !onScreen(old)) continue;
      // A row from outside the view starts at its edge.
      const start = Math.max(-old.height, Math.min(view, old.top));
      const moved = onScreen(old) ? old.top - now.top : start - now.top;
      moves.set(node, moved);
      // Nested content already travels with the row around it.
      const own = moved - (moves.get(parent) || 0);
      if (Math.abs(own) >= 1) running.push(node.animate({ translate: [`0 ${own}px`, '0 0'] }, slideTiming));
    }
    if (!running.length) return;
    const batch = running;
    void Promise.allSettled(batch.map(animation => animation.finished)).then(() => {
      if (running !== batch) return;
      running = [];
      settle?.();
    });
  }
  // Capture runs before the step buttons toggle; the next frame comes after both they and native summaries did.
  box.addEventListener('click', event => {
    const control = event.target.closest?.(CONTROL);
    if (!control || !box.contains(control) || prefersReducedMotion()) return;
    const before = measure(units(control));
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => { frame = 0; play(control, before); });
  }, true);
  return { stop, get active() { return running.length > 0; } };
}
