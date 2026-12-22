// One owner for transcript positioning, including delayed layout and session restores.
export function createTranscriptViewport(box, { onPositionChange } = {}) {
  const positions = new Map();
  let owner, position, writing = false, lastTop = box.scrollTop, lastAtBottom = true;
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
    return { bottom: box.scrollHeight - box.scrollTop - box.clientHeight < 80,
      key: node?.dataset.messageKey, offset: node ? top(node) : 0 };
  }
  function remember() {
    if (!box.querySelector('[data-message-key]')) { emit(); return; }
    position = capture();
    if (owner) positions.set(owner, position);
    emit();
  }
  function restore() {
    if (!position || !box.querySelector('[data-message-key]')) { emit(); return; }
    writing = true;
    if (position.bottom) box.scrollTop = box.scrollHeight;
    else {
      const node = [...box.children].find(node => node.dataset.messageKey === position.key);
      if (node) box.scrollTop += top(node) - position.offset;
    }
    lastTop = box.scrollTop;
    writing = false;
    emit();
  }
  const observer = new ResizeObserver(restore);
  observer.observe(box);
  box.addEventListener('scroll', () => {
    if (!writing && box.scrollTop !== lastTop) { lastTop = box.scrollTop; remember(); }
  }, { passive: true });
  return {
    begin(key) {
      if (owner !== key) {
        remember(); owner = key;
        position = positions.get(key) || { bottom: true };
      } else if (box.querySelector('[data-message-key]')) remember();
      return position;
    },
    end() {
      restore();
      observer.disconnect(); observer.observe(box);
      for (const node of box.children) observer.observe(node);
      remember();
    },
    scrollToBottom() {
      position = { bottom: true };
      if (owner) positions.set(owner, position);
      writing = true;
      box.scrollTop = box.scrollHeight;
      lastTop = box.scrollTop;
      writing = false;
      emit();
    },
    get position() { return position; },
    get atBottom() { return isAtBottom(); },
  };
}
