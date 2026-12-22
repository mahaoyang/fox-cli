import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeDirectory } from './paths.mjs';

export function resolveHint(value, base) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 || /[\0\r\n]/.test(value)) return;
  const source = value.replaceAll('\\', '/');
  if (/^\/\/|^[a-z]+:\/\//i.test(source)) return;
  return normalizeDirectory(/^(?:[a-z]:\/|~\/|\/)/i.test(source) ? source : path.resolve(base, source));
}

// Match complete path components only. Never parse shell commands or walk the disk.
// Hints come nearest first. A file a tool really touched beats a guess from its directory; only several touched files are ambiguous.
export async function findTurnPath(source, cwd, hints) {
  if (!Array.isArray(hints) || !hints.length) return;
  const relative = source.replaceAll('\\', '/');
  if (relative.split('/').includes('..')) return;
  const parts = relative.split('/').filter(part => part && part !== '.');
  if (!parts.length) return;
  const candidates = new Set(), touched = new Set();
  for (const hint of hints.slice(0, 32)) {
    if (!hint || typeof hint !== 'object') continue;
    const base = hint.cwd == null ? cwd : resolveHint(hint.cwd, cwd);
    if (!base) continue;
    if (!hint.file && hint.cwd) candidates.add(path.join(base, ...parts));
    const location = hint.file ? resolveHint(hint.file, base) : base;
    if (!location) continue;
    const components = location.split(path.sep);
    if (components.length > 256) continue;
    for (let i = 0; i <= components.length - parts.length; i++) {
      if (parts.every((part, j) => components[i + j] === part)) {
        const file = components.slice(0, i + parts.length).join(path.sep);
        candidates.add(file);
        if (hint.file && file === location) touched.add(file);
        if (candidates.size > 64) return;
      }
    }
  }
  const matches = [];
  for (const file of candidates) {
    const stat = await fs.stat(file).catch(() => null);
    if (stat && (!relative.endsWith('/') || stat.isDirectory())) matches.push(file);
  }
  const exact = matches.filter(file => touched.has(file));
  if (exact.length > 1) throw Object.assign(new Error('本轮存在多个匹配路径'), { candidates: exact.sort() });
  return exact[0] || matches[0];
}
