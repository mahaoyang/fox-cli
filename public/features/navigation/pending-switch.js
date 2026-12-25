const CHECK_MS = 400;

// Owns the one CLI/account pick made while its session is busy, and applies it once the session goes idle.
// The pick belongs to a view: it is dropped when the user moves on or the target stops being usable.
export function createPendingSwitch({ selected, captureView, findTarget, isIdle, onApply, onChange }) {
  let pick = null, timer = null; // { itemId, sessionId, targetId, kind, current }
  function clear() {
    if (!pick) return;
    pick = null; clearInterval(timer); timer = null;
    onChange();
  }
  function settle() {
    const { itemId, sessionId, targetId, kind, current } = pick;
    const item = selected(), target = findTarget(targetId, kind);
    if (!current() || item?.id !== itemId || (item.sessionId || null) !== sessionId || !target) return clear();
    if (!isIdle()) return;
    clear();
    onApply(item, sessionId, target);
  }
  function remember(item, target, kind) {
    pick = { itemId: item.id, sessionId: item.sessionId || null, targetId: target.id, kind, current: captureView() };
    clearInterval(timer); timer = setInterval(settle, CHECK_MS);
    onChange();
  }
  // Creating the first session changes the view under a remembered pick. Call before the view is invalidated;
  // the returned function points the pick at the new session.
  function keepForCreated(item) {
    const kept = pick;
    if (!kept || kept.sessionId || kept.itemId !== item.id || !kept.current()) return () => {};
    return sessionId => {
      if (pick !== kept) return;
      kept.sessionId = sessionId;
      kept.current = captureView();
      onChange();
    };
  }
  return { remember, clear, keepForCreated, current: () => pick?.current() ? pick : null };
}
