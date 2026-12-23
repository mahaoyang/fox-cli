const RELEASE_MS = 700;

// The context ring's compaction states. The release only plays where the user watched compaction end,
// so switching away from a compacting session stays silent.
export function createCompactionGauge(button) {
  let owner = null, compacting = false, releaseTimer = 0;
  function endRelease() {
    clearTimeout(releaseTimer);
    button.classList.remove('is-compacted');
  }
  function sync(next) {
    const finished = compacting && !next.compacting && owner === next.owner;
    if (owner !== next.owner || next.compacting) endRelease();
    ({ owner, compacting } = next);
    button.classList.toggle('is-compacting', compacting);
    button.ariaBusy = String(compacting);
    if (compacting) {
      button.title = `正在压缩上下文\n${button.title}`.replace(/\n点击压缩$/, '');
    }
    if (!finished) return;
    button.classList.add('is-compacted');
    releaseTimer = setTimeout(endRelease, RELEASE_MS);
  }
  return { sync };
}
