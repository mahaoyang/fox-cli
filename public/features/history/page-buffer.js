import { api } from '../../modules/api.js';

const PREFETCH_DEPTH = 2;

export function createHistoryPageBuffer({ isCurrent, url, historyVersion, before }) {
  const abort = new AbortController();
  const pages = [];
  let pending, timer, cursor = before, version = historyVersion;
  function prefetch() {
    if (abort.signal.aborted || !isCurrent() || cursor == null || pages.length >= PREFETCH_DEPTH || pending || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void fill();
    }, 40);
  }
  function fill() {
    if (abort.signal.aborted || !isCurrent() || cursor == null || pages.length >= PREFETCH_DEPTH) return;
    if (pending) return pending;
    const run = async () => {
      const query = new URLSearchParams({ page: '1', before: cursor, historyVersion: version });
      const response = await api(url + '&' + query, 'GET', undefined, { signal: abort.signal, retry: false });
      if (!isCurrent() || abort.signal.aborted) return;
      if (response.stale) {
        if (response.historyVersion?.split(':')[0] !== version?.split(':')[0]) {
          cursor = null;
          return;
        }
        version = response.historyVersion;
        return true;
      }
      pages.push(response);
      cursor = response.before;
      return true;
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
    get more() { return !abort.signal.aborted && isCurrent() && (pages.length > 0 || cursor != null); },
    async take() {
      if (!pages.length) {
        clearTimeout(timer); timer = undefined;
        if (!await fill() || !isCurrent()) return;
        if (!pages.length) await fill();
      }
      const page = isCurrent() ? pages.shift() : undefined;
      prefetch();
      return page;
    },
    close() { abort.abort(); clearTimeout(timer); pages.length = 0; },
  };
}
