export function estimateOutputTokens(text = '') {
  const cjk = (text.match(/[　-鿿豈-﫿＀-￯]/g) || []).length;
  return cjk * 0.65 + (text.length - cjk) * 0.25;
}

// One turn's live output count: actual tokens of finished model calls plus an estimate for the streaming one.
export function createOutputProgress(report) {
  let finished = 0, streaming = 0;
  const publish = () => report(finished + Math.round(streaming));
  return {
    start() { streaming = 0; },
    add(tokens) { if (tokens > 0) { streaming += tokens; publish(); } },
    finish(actual) {
      finished += Number.isFinite(actual) && actual >= 0 ? actual : Math.round(streaming);
      streaming = 0;
      publish();
    },
  };
}
