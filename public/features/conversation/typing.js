import { prefersReducedMotion } from '../../ui/motion.js';
// Type newly joined text in. The full text stays in the DOM, so layout, scrolling, selection and copying are
// unaffected; a highlight only keeps the part that has not been typed yet transparent.
const charMs = 32, maxMs = 900;

function untypedRange(bubble, shown) {
  const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(), left = shown; node; node = walker.nextNode()) {
    if (left < node.length) {
      return new StaticRange({ startContainer: node, startOffset: left, endContainer: bubble, endOffset: bubble.childNodes.length });
    }
    left -= node.length;
  }
}

// `rowFor` returns the row currently showing a key, or nothing once it is gone.
export function createTyping(rowFor) {
  const running = new Map();
  let frame;
  const highlight = () => {
    if (!CSS.highlights.has('untyped')) CSS.highlights.set('untyped', new Highlight());
    return CSS.highlights.get('untyped');
  };
  function paint(now) {
    frame = null;
    for (const [key, run] of running) {
      if (run.range) highlight().delete(run.range);
      // Rows are replaced as text arrives and links are bound, so find the text again on every frame.
      const row = rowFor(key);
      const shown = Math.floor(run.from + (now - run.startedAt) * run.speed);
      run.shown = Math.max(run.from, shown);
      run.range = row?.isConnected && untypedRange(row.querySelector('.message-bubble'), run.shown);
      if (run.range) highlight().add(run.range);
      else running.delete(key);
    }
    if (running.size) frame ??= requestAnimationFrame(paint);
  }
  return {
    revise(key, previous) {
      const row = rowFor(key);
      if (prefersReducedMotion() || !globalThis.Highlight || !row?.isConnected) return;
      const run = running.get(key);
      if (run?.range) highlight().delete(run.range);
      running.delete(key);

      // Stack the outgoing line over the final layout. Earlier messages stay visible.
      const bubble = row.querySelector('.message-bubble');
      const index = previous.childElementCount - 1;
      const incoming = [...bubble.children].slice(index);
      if (!incoming.length) return;
      const from = previous.textContent.length - previous.lastElementChild.textContent.length;
      previous.removeAttribute('data-output-index');
      previous.setAttribute('aria-hidden', 'true');
      previous.inert = true;
      previous.classList.add('revision-out');
      for (const part of incoming) part.classList.add('revision-in');
      row.append(previous);
      const fade = previous.animate({ opacity: [1, 0] }, { duration: 170, easing: 'ease-out' });
      fade.onfinish = fade.oncancel = () => {
        previous.remove();
        if (rowFor(key) !== row || !row.isConnected) return;
        for (const part of incoming) part.classList.remove('revision-in');
        this.start(key, from);
      };
    },
    // `from` is how much of the row was already on screen. Text joining mid-animation continues from there.
    start(key, from) {
      const row = rowFor(key);
      if (prefersReducedMotion() || !globalThis.Highlight || !row?.isConnected) return;
      const previous = running.get(key);
      from = previous?.shown ?? from;
      const length = row.querySelector('.message-bubble').textContent.length - from;
      if (length <= 0) return;
      const now = performance.now();
      running.set(key, { from, shown: from, startedAt: now, speed: Math.max(1 / charMs, length / maxMs), range: previous?.range });
      // Hide the new text before its first paint.
      cancelAnimationFrame(frame);
      paint(now);
    },
    stop() {
      cancelAnimationFrame(frame);
      frame = null;
      for (const run of running.values()) if (run.range) highlight().delete(run.range);
      running.clear();
    },
  };
}
