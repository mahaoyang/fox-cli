import fs from 'node:fs';
import path from 'node:path';
import { attachmentToken, readAttachmentToken } from '../../../shared/contracts/attachment.js';
import { readJson, writeJson } from '../persistence/json.mjs';

function rootOf(data) {
  const root = path.join(data, 'attachments');
  if (fs.existsSync(root) && (fs.lstatSync(root).isSymbolicLink() || fs.realpathSync(root) !== path.resolve(root))) throw new Error('附件目录路径已改变');
  return root;
}
function fileOf(data, file) {
  const root = rootOf(data), relative = path.relative(root, file);
  const parts = relative.split(path.sep);
  if (parts.length !== 2 || parts.some(p => !p || p === '.' || p === '..') || path.isAbsolute(relative)) throw new Error('附件路径无效');
  const folder = path.dirname(file);
  if (fs.lstatSync(folder).isSymbolicLink() || fs.lstatSync(file).isSymbolicLink() || !fs.statSync(file).isFile()) throw new Error('附件路径已改变');
  return file;
}
export function attachmentDirectory(data) {
  const root = rootOf(data), folder = path.join(root, 'library');
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(folder).isSymbolicLink() || fs.realpathSync(folder) !== path.resolve(folder)) throw new Error('附件目录路径已改变');
  return folder;
}
export function resolveAttachment(token) {
  const ref = readAttachmentToken(token);
  if (!ref || !path.isAbsolute(ref.path)) return null;
  const data = path.dirname(path.dirname(path.dirname(ref.path)));
  try {
    fileOf(data, ref.path);
    const saved = readJson(path.join(data, 'attachment-library.json'), {})[ref.path];
    return saved ? { path: ref.path, name: saved.name, local: false } : null;
  } catch { return null; }
}
export function registerAttachment(data, ref, sourceSessionId, legacyToken) {
  fileOf(data, ref.path);
  const index = readJson(path.join(data, 'attachment-library.json'), {});
  const prior = index[ref.path] || {};
  index[ref.path] = { ...prior, path: ref.path, name: ref.name, createdAt: prior.createdAt || new Date().toISOString(), sourceSessionId: prior.sourceSessionId || sourceSessionId,
    aliases: [...new Set([...(prior.aliases || []), ...(legacyToken ? [JSON.stringify([sourceSessionId, legacyToken])] : [])])] };
  writeJson(path.join(data, 'attachment-library.json'), index);
}
function adoptAliases(data, entries, index) {
  let changed = false;
  // Adopt legacy files in place; never rewrite saved paths or move bytes.
  for (const entry of entries) for (const [token, ref] of Object.entries(entry.files || {})) {
    if (ref.local || !ref.path) continue;
    try {
      fileOf(data, ref.path);
      const old = index[ref.path] || {};
      const alias = JSON.stringify([entry.sessionId, token]);
      if (old.aliases?.includes(alias)) continue;
      changed = true;
      index[ref.path] = { ...old, path: ref.path, name: ref.name, createdAt: old.createdAt || fs.statSync(ref.path).birthtime.toISOString(), sourceSessionId: old.sourceSessionId || entry.sessionId,
        aliases: [...new Set([...(old.aliases || []), alias])] };
    } catch { /* Missing or external files are not owned by the library. */ }
  }
  return changed;
}

export function adoptAttachmentAliases(data, entries) {
  const file = path.join(data, 'attachment-library.json');
  const index = readJson(file, {});
  if (adoptAliases(data, entries, index)) writeJson(file, index);
}

export function listAttachments(data, entries = []) {
  const root = rootOf(data), indexFile = path.join(data, 'attachment-library.json');
  const index = readJson(indexFile, {}), rows = [...entries];
  adoptAliases(data, rows, index);
  const contexts = rows.map(entry => ({ entry, text: JSON.stringify({ events: entry.events, workState: entry.workState, session: entry.session, continuation: entry.continuation, transferSeed: entry.transferSeed, transferReferences: entry.transferReferences }) }));
  const files = [];
  for (const dir of fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }) : []) {
    if (!dir.isDirectory() || dir.isSymbolicLink()) continue;
    for (const child of fs.readdirSync(path.join(root, dir.name), { withFileTypes: true })) {
      if (!child.isFile() || child.isSymbolicLink()) continue;
      const file = path.join(root, dir.name, child.name), stat = fs.statSync(file);
      const meta = index[file] ||= { path: file, name: child.name, createdAt: stat.birthtime.toISOString(), sourceSessionId: dir.name, aliases: [] };
      const references = [];
      for (const { entry, text } of contexts) {
        const escaped = value => JSON.stringify(value).slice(1, -1);
        const named = Object.entries(entry.files || {}).some(([token, ref]) => ref.path === file && text.includes(escaped(token)));
        if (named || text.includes(escaped(file)) || text.includes(encodeURIComponent(file)) || text.includes(encodeURIComponent(JSON.stringify({ path: file, name: meta.name })))) {
          references.push({ sessionId: entry.sessionId, title: entry.title || entry.sessionId, archived: !!entry.archivedAt });
        }
      }
      files.push({ ...meta, size: stat.size, token: attachmentToken(file, meta.name), references });
    }
  }
  for (const file of Object.keys(index)) if (!files.some(row => row.path === file)) delete index[file];
  writeJson(indexFile, index);
  return files.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
export function deleteAttachments(data, paths, entries, confirmed) {
  if (confirmed !== true || !Array.isArray(paths) || !paths.length) throw new Error('请明确确认要删除的附件');
  const files = listAttachments(data, entries), selected = paths.map(file => files.find(row => row.path === file));
  if (selected.some(row => !row)) throw new Error('附件不存在，请刷新列表');
  const result = { cleaned: 0, bytes: 0, errors: [] };
  for (const row of selected) {
    try { fs.unlinkSync(fileOf(data, row.path)); result.cleaned++; result.bytes += row.size; }
    catch (error) { result.errors.push(error.message); }
  }
  listAttachments(data, entries);
  return result;
}
