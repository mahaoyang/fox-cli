// One owner for transcript positioning, including delayed layout and session restores.
export function createTranscriptViewport(box, { onPositionChange } = {}) {
  const positions = new Map();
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
    if (owner) positions.set(owner, position);
    emit();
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
        remember(); reading = null; owner = key;
        position = positions.get(key) || { bottom: true };
      } else if (box.querySelector('[data-message-key]')) remember();
      return position;
    },
    end() {
      restore();
      observeRows();
      remember();
    },
    scrollToBottom() {
      reading = null;
      position = { bottom: true };
      if (owner) positions.set(owner, position);
      restore();
    },
    get position() { return position; },
    get atBottom() { return isAtBottom(); },
  };
}
