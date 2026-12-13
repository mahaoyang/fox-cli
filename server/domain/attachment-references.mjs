// Project only fields that can contain references. The caller supplies history
// separately so a cold session never invokes its lazy events getter here.
export function referenceContext({ files, workState, session, continuation, transferSeed, transferReferences }) {
  return { files, workState, session, continuation, transferSeed, transferReferences };
}

export function referencedPaths(files, { files: aliases, ...context }, events) {
  const text = JSON.stringify({ events, ...context });
  const escaped = value => JSON.stringify(value).slice(1, -1);
  const hits = new Set();
  for (const [token, ref] of Object.entries(aliases || {})) {
    if (text.includes(escaped(token))) hits.add(ref.path);
  }
  // Search each directory prefix once, then compare filenames only at hits.
  const groups = new Map();
  for (const { path, name } of files) {
    const dir = path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
    for (const [prefix, needle] of [
      [escaped(dir), escaped(path)],
      [encodeURIComponent(dir), encodeURIComponent(path)],
      [encodeURIComponent(escaped(dir)), encodeURIComponent(JSON.stringify({ path, name }))],
    ]) {
      if (!prefix) continue;
      if (!groups.has(prefix)) groups.set(prefix, []);
      groups.get(prefix).push({ path, needle, offset: needle.indexOf(prefix) });
    }
  }
  for (const [prefix, candidates] of groups) {
    for (let at = text.indexOf(prefix); at >= 0; at = text.indexOf(prefix, at + 1)) {
      for (const { path, needle, offset } of candidates) {
        if (at >= offset && text.startsWith(needle, at - offset)) hits.add(path);
      }
    }
  }
  return hits;
}
