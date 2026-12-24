import { createHistoryCursor } from './pages.js';

const PREFETCH_DEPTH = 2;

export function createHistoryPageBuffer({ isCurrent, readPage, historyVersion, before }) {
  const abort = new AbortController();
  const pages = [];
  const cursor = createHistoryCursor({ readPage, before, historyVersion, signal: abort.signal });
  let pending, timer;
  function prefetch() {
    if (!cursor.more || !isCurrent() || pages.length >= PREFETCH_DEPTH || pending || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void fill();
    }, 40);
  }
  function fill() {
    if (!cursor.more || !isCurrent() || pages.length >= PREFETCH_DEPTH) return;
    if (pending) return pending;
    const run = async () => {
      const page = await cursor.next();
      if (!isCurrent() || abort.signal.aborted) return;
      if (page) pages.push(page);
      return !!page || cursor.more;
    };
    pending = run().catch(() => false).then(progress => {
      pending = undefined;
      if (progress) prefetch();
      return progress;
    });
    return pending;
  }
  return {
    prefetch,
    get more() { return !abort.signal.aborted && isCurrent() && (pages.length > 0 || cursor.more); },
    async take(deadline) {
      if (!pages.length) {
        clearTimeout(timer); timer = undefined;
        // A display change may stop waiting without consuming the pending page.
        for (let attempt = 0; attempt < 2 && !pages.length; attempt++) {
          const progress = fill();
          if (!await (deadline ? Promise.race([progress, deadline]) : progress) || !isCurrent()) return;
        }
      }
      const page = isCurrent() ? pages.shift() : undefined;
      prefetch();
      return page;
    },
    close() { abort.abort(); clearTimeout(timer); pages.length = 0; },
  };
}
