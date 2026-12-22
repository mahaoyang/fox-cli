// Keep structured references even when a large Write input is truncated for history.
export function toolPaths(update) {
  let input = update.rawInput;
  if (typeof input === 'string' && input.trimStart().startsWith('{')) {
    try { input = JSON.parse(input); } catch { input = null; }
  }
  const valid = value => typeof value === 'string' && value.length > 0 && value.length <= 4096;
  const cwd = [update.cwd, input?.cwd, input?.workdir, input?.working_directory].find(valid);
  const locations = Array.isArray(update.locations) ? update.locations.slice(0, 32) : [];
  const paths = [...new Set([input?.file_path, input?.path, ...locations.map(item => item?.path)].filter(valid))];
  return { ...(cwd && { cwd }), ...(paths.length && { paths }) };
}

// Nearest first. Stops at the turn's start unless the whole session is asked for.
export function precedingPaths(messages, message, { session = false } = {}) {
  const hints = [], seen = new Set();
  function add(cwd, file) {
    const key = JSON.stringify([cwd, file]);
    if (seen.has(key)) return;
    seen.add(key);
    hints.push({ cwd, file });
  }
  for (let i = messages.lastIndexOf(message) - 1; i >= 0 && hints.length < 32; i--) {
    const row = messages[i];
    if (!session && (row.role === 'user' || row.compaction || row.historyOrigin !== message.historyOrigin)) break;
    if (row.role !== 'tool' || row.status !== 'completed') continue;
    if (row.cwd) add(row.cwd);
    for (const file of row.paths || []) {
      if (hints.length >= 32) break;
      add(row.cwd, file);
    }
  }
  return hints;
}
