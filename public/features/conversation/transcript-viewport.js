import { prefersReducedMotion, settleEasing, slideTiming } from '../../ui/motion.js';
import { createDisclosureMotion } from './disclosure-motion.js';
import { createSessionMotion } from './session-motion.js';
import { createTranscriptViewCache } from './transcript-view-cache.js';
// One owner for transcript positioning, including delayed layout and session restores.
export function createTranscriptViewport(box, { onPositionChange, switchDirection = () => null } = {}) {
  const positions = createTranscriptViewCache(), sessionMotion = createSessionMotion(box);
  let owner, position, reading, switched = false, lastTop = box.scrollTop, lastAtBottom = true;
  box.style.overflowAnchor = 'none';
  box.style.scrollBehavior = 'auto';
  const top = node => node.getBoundingClientRect().top - box.getBoundingClientRect().top;
  const isAtBottom = () => !box.querySelector('[data-message-key]') || box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  function emit() {
    const next = isAtBottom();
    if (next === lastAtBottom) return;
    lastAtBottom = next;
    onPositionChange?.({ atBottom: next });
  }
  function capture() {
    const node = [...box.children].find(node => node.dataset.messageKey && node.offsetHeight && node.getBoundingClientRect().bottom > box.getBoundingClientRect().top);
    // A short open section may still be within the normal bottom threshold.
    if (reading && (!box.contains(reading) || !reading.matches('details[open], .quiet-more[aria-expanded="true"]'))) {
      reading = null;
    }
    return { bottom: !reading && isAtBottom(),
      key: node?.dataset.messageKey, offset: node ? top(node) : 0, height: node?.offsetHeight ?? 0 };
  }
  const disclosure = createDisclosureMotion(box, { settle: () => restore() });
  // During a local send, the composer shrinks and the reply can grow on every frame.
  // Ease the remaining distance to the live bottom without restarting on each resize.
  let returnFrame = 0;
  function stopReturn() {
    cancelAnimationFrame(returnFrame);
    returnFrame = 0;
  }
  function scrollToBottom({ smooth = false } = {}) {
    disclosure.stop();
    reading = null;
    position = { bottom: true };
    if (smooth && returnFrame) return;
    stopReturn();
    const distance = () => box.scrollHeight - box.clientHeight - box.scrollTop;
    const gap = distance();
    if (!smooth || prefersReducedMotion() || gap < 2) return restore();
    dropGlide();
    // A short trip gets the normal slide time. Even a long history settles within 360ms.
    const screens = gap / Math.max(1, box.clientHeight);
    const duration = slideTiming.duration + Math.min(140, 56 * Math.log2(1 + screens));
    let start, remaining = 1;
    function step(now) {
      start ??= now - 1000 / 60;
      const next = Math.max(0, 1 - (now - start) / duration);
      if (!next || prefersReducedMotion()) {
        returnFrame = 0;
        restore();
        return;
      }
      box.scrollTop += distance() * (1 - (next / remaining) ** 3);
      lastTop = box.scrollTop;
      remaining = next;
      returnFrame = requestAnimationFrame(step);
    }
    returnFrame = requestAnimationFrame(step);
  }
  // Intermediate scroll offsets and transformed row positions are not reading anchors.
  function remember() {
    if (returnFrame || disclosure.active) return;
    if (!box.querySelector('[data-message-key]')) { emit(); return; }
    position = capture();
    emit();
  }
  // A sent message or a queue change moves the rows above it. Show that move as a short glide instead of a jump.
  const glides = new Set();
  let gliding, glideFrame;
  // Call before the change; `end` finishes it, or the next frame when only the queue changed.
  function glide() {
    if (returnFrame || gliding || prefersReducedMotion()) return;
    const node = [...box.children].findLast(node => node.dataset.messageKey);
    if (!node) return;
    gliding = { key: node.dataset.messageKey, top: top(node) };
    glideFrame = requestAnimationFrame(finishGlide);
  }
  function finishGlide() {
    if (!gliding) return;
    const { key, top: before } = gliding;
    dropGlide();
    restore();
    const node = [...box.children].findLast(node => node.dataset.messageKey === key);
    const moved = node ? before - top(node) : 0;
    if (Math.abs(moved) < 1 || Math.abs(moved) > box.clientHeight) return;
    // Additive, so a second change during a glide continues from where the rows are.
    const animation = box.animate({ translate: [`0 ${moved}px`, '0 0'] }, { duration: 220, easing: settleEasing, composite: 'add' });
    glides.add(animation);
    animation.onfinish = animation.oncancel = () => glides.delete(animation);
  }
  function dropGlide() {
    cancelAnimationFrame(glideFrame);
    gliding = null;
  }
  function restore() {
    if (returnFrame || disclosure.active) return;
    if (!position || !box.querySelector('[data-message-key]')) { emit(); return; }
    if (position.bottom) box.scrollTop = box.scrollHeight;
    else {
      const rows = [...box.children];
      const anchor = rows.find(node => node.dataset.messageKey === position.key);
      // A quiet mode can hide the saved row. Prefer the next visible message.
      let node = anchor;
      while (node && (!node.dataset.messageKey || !node.offsetHeight)) node = node.nextElementSibling;
      const joined = !anchor && rows.find(row => row.joinedKeys?.includes(position.key));
      if (node) box.scrollTop += top(node) - (node === anchor ? position.offset : 0);
      else if (joined) {
        // The joined text ends the row, so preserve its bottom edge.
        box.scrollTop += top(joined) + joined.offsetHeight - position.offset - position.height;
      } else if (switched || anchor) {
        position = { bottom: true };
        box.scrollTop = box.scrollHeight;
      }
    }
    lastTop = box.scrollTop;
    emit();
  }
  // Opening a disclosure is a request to read here. Do not treat the
  // resulting increase in height as new output to follow to the bottom.
  box.addEventListener('click', event => {
    if (returnFrame && event.target.closest?.('.quiet-more, details > summary')) {
      stopReturn();
      remember();
    }
    if (!position?.bottom) return;
    // Step buttons already toggled in their handler. Native summaries toggle
    // after dispatch, unless the user was dragging to select the heading.
    const button = event.target.closest?.('.quiet-more');
    if (button) {
      if (button.getAttribute('aria-expanded') !== 'true') return;
      reading = button;
    } else {
      const summary = event.target.closest?.('details[data-detail] > summary');
      if (!summary || event.defaultPrevented || summary.parentElement.open) return;
      reading = summary.parentElement;
    }
    position.bottom = false;
  });
  const observer = new ResizeObserver(restore);
  observer.observe(box);
  const observed = new Set();
  function observeRows() {
    for (const node of observed) {
      if (node.parentNode === box) continue;
      observer.unobserve(node);
      observed.delete(node);
    }
    for (const node of box.children) {
      if (observed.has(node)) continue;
      // Padding and borders also move every subsequent message.
      observer.observe(node, { box: 'border-box' });
      observed.add(node);
    }
  }
  box.addEventListener('scroll', () => {
    if (box.scrollTop === lastTop) return;
    stopReturn();
    disclosure.stop();
    lastTop = box.scrollTop;
    reading = null;
    remember();
  }, { passive: true });
  return {
    begin(key) {
      if (owner !== key) {
        disclosure.stop();
        dropGlide();
        for (const animation of glides) animation.cancel();
        // Keep the bottom intent when leaving mid-return, never cache a halfway frame.
        remember();
        stopReturn();
        const saved = positions.take(key);
        if (owner != null && position) positions.save(owner, position);
        // The first paint has nothing to switch from.
        sessionMotion.leave(owner == null ? null : switchDirection(owner, key));
        reading = null; owner = key;
        position = saved || { bottom: true };
        switched = true;
      } else if (box.querySelector('[data-message-key]')) remember();
      return position;
    },
    glide,
    end() {
      restore();
      finishGlide();
      observeRows();
      if (box.querySelector('[data-message-key]')) switched = false;
      remember();
      sessionMotion.enter();
    },
    scrollToBottom,
    get returning() { return Boolean(returnFrame); },
    get position() { return position; },
    get atBottom() { return isAtBottom(); },
  };
}
