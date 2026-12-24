import { createTranscriptViewCache } from './transcript-view-cache.js';
// One owner for transcript positioning, including delayed layout and session restores.
export function createTranscriptViewport(box, { onPositionChange } = {}) {
  const positions = createTranscriptViewCache();
  let owner, position, reading, lastTop = box.scrollTop, lastAtBottom = true;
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
    const node = [...box.children].find(node => node.dataset.messageKey && node.getBoundingClientRect().bottom > box.getBoundingClientRect().top);
    // A short open section may still be within the normal bottom threshold.
    if (reading && (!box.contains(reading) || !reading.matches('details[open], .quiet-more[aria-expanded="true"]'))) {
      reading = null;
    }
    return { bottom: !reading && isAtBottom(),
      key: node?.dataset.messageKey, offset: node ? top(node) : 0, height: node?.offsetHeight ?? 0 };
  }
  function remember() {
    if (!box.querySelector('[data-message-key]')) { emit(); return; }
    position = capture();
    emit();
  }
  // A sent message or a queue change moves the rows above it. Show that move as a short glide instead of a jump.
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const glides = new Set();
  let gliding, glideFrame;
  // Call before the change; `end` finishes it, or the next frame when only the queue changed.
  function glide() {
    if (gliding || reduced.matches) return;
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
    const animation = box.animate({ translate: [`0 ${moved}px`, '0 0'] }, { duration: 220, easing: 'cubic-bezier(.2, .8, .2, 1)', composite: 'add' });
    glides.add(animation);
    animation.onfinish = animation.oncancel = () => glides.delete(animation);
  }
  function dropGlide() {
    cancelAnimationFrame(glideFrame);
    gliding = null;
  }
  function restore() {
    if (!position || !box.querySelector('[data-message-key]')) { emit(); return; }
    if (position.bottom) box.scrollTop = box.scrollHeight;
    else {
      const node = [...box.children].find(node => node.dataset.messageKey === position.key);
      if (node) box.scrollTop += top(node) - position.offset;
      else {
        // The row was joined into an earlier one: its text now ends that row, so keep the bottom edge in place.
        const row = [...box.children].find(node => node.joinedKeys?.includes(position.key));
        if (row) box.scrollTop += top(row) + row.offsetHeight - position.offset - position.height;
      }
    }
    lastTop = box.scrollTop;
    emit();
  }
  // Opening a disclosure is a request to read here. Do not treat the
  // resulting increase in height as new output to follow to the bottom.
  box.addEventListener('click', event => {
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
    lastTop = box.scrollTop;
    reading = null;
    remember();
  }, { passive: true });
  return {
    begin(key) {
      if (owner !== key) {
        dropGlide(); for (const animation of [...glides]) animation.cancel();
        remember();
        const saved = positions.take(key);
        if (owner != null && position) positions.save(owner, position);
        reading = null; owner = key;
        position = saved || { bottom: true };
      } else if (box.querySelector('[data-message-key]')) remember();
      return position;
    },
    glide,
    end() {
      restore();
      finishGlide();
      observeRows();
      remember();
    },
    scrollToBottom() {
      reading = null;
      position = { bottom: true };
      restore();
    },
    get position() { return position; },
    get atBottom() { return isAtBottom(); },
  };
}
