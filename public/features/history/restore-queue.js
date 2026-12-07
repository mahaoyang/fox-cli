// Only the latest navigation owns the transcript. A slow obsolete read cannot
// block the next tab, even when the user returns to the same session.
export function createHistoryRestoreQueue({ showHistoryLoading }) {
  let pending;
  function afterPaint() {
    if (document.hidden) return Promise.resolve();
    return new Promise(resolve => {
      let frame;
      const finish = () => {
        cancelAnimationFrame(frame);
        document.removeEventListener('visibilitychange', onVisibilityChange);
        resolve();
      };
      const onVisibilityChange = () => { if (document.hidden) finish(); };
      document.addEventListener('visibilitychange', onVisibilityChange);
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(finish); });
    });
  }

  async function restore({ cached, current, prepare, read, commit }) {
    const finish = cached ? () => {} : showHistoryLoading();
    const request = {};
    pending = request;
    let entry, ready = false;
    try {
      prepare();
      entry = await read();
      ready = pending === request && current();
    } finally {
      if (pending === request) pending = null;
      finish({ renderEmpty: !ready && current() });
    }
    if (!ready) return false;
    commit(entry);
    await afterPaint();
    return current();
  }

  return { restore };
}
