import { api } from '../../core/api.js';

const MAX_EXTRA_READS = 8, TIME_LIMIT_MS = 600;

// Both the transcript and archive preview URLs already identify the session.
export function historyPageReader(url) {
  return ({ before, historyVersion, signal } = {}) => {
    const query = new URLSearchParams({ page: '1' });
    if (before != null) query.set('before', before);
    if (historyVersion) query.set('historyVersion', historyVersion);
    return api(url + '&' + query, 'GET', undefined, { signal, retry: before == null });
  };
}

// Only the cursor follows newer revisions. The original snapshot version still
// determines which live packets must be replayed after the read.
export function createHistoryCursor({ readPage, before, historyVersion, signal }) {
  return {
    get more() { return before != null && !signal.aborted; },
    async next() {
      const page = await readPage({ before, historyVersion, signal });
      if (signal.aborted) return;
      if (page.stale) {
        if (page.historyVersion?.split(':')[0] !== historyVersion?.split(':')[0]) before = null;
        else historyVersion = page.historyVersion;
        return;
      }
      before = page.before;
      return page;
    },
  };
}

// Extend the latest page before painting. On failure keep the contiguous
// prefix already fetched and let normal scrolling retry the next page.
export async function completeHistoryPage(snapshot, { readPage, filled, coverFrom, signal }) {
  let { events, historyStart, historyBefore, historyVersion } = snapshot;
  if (historyBefore == null || signal.aborted) return snapshot;
  const cursor = createHistoryCursor({ readPage, before: historyBefore, historyVersion,
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIME_LIMIT_MS)]) });
  for (let reads = 0; reads < MAX_EXTRA_READS && cursor.more; reads++) {
    if ((coverFrom == null || historyStart <= coverFrom) && filled(events)) break;
    let page;
    try { page = await cursor.next(); } catch { break; }
    if (!page) continue;
    events = page.events.concat(events);
    historyStart = page.start;
    historyBefore = page.before;
  }
  return { ...snapshot, events, historyStart, historyBefore };
}
