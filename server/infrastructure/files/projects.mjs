import fs from 'node:fs';
import path from 'node:path';

export function createProjectStorage(DATA) {
  function isReferenced(cwd, directories) {
    const target = path.resolve(cwd);
    return directories.some(directory => {
      if (!directory) return false;
      let other = path.resolve(directory);
      try { other = fs.realpathSync(other); } catch {}
      const overlaps = (parent, child) => {
        const relative = path.relative(parent, child);
        return !relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
      };
      return overlaps(target, other) || overlaps(other, target);
    });
  }

  // Unowned folders under DATA/workspace/projects: no session, archived or not, and no registry entry points into them.
  // The grace period protects a folder whose session is still being created.
  function cleanupOrphanProjects(workspaceReferenced, grace) {
    const result = { cleaned: 0, skipped: 0, bytes: 0, errors: [] };
    const root = path.join(DATA, 'workspace', 'projects');
    if (!fs.existsSync(root)) return result;
    if (fs.lstatSync(root).isSymbolicLink() || fs.realpathSync(root) !== path.resolve(root)) { result.errors.push('会话目录路径已改变，未清理'); return result; }
    const size = dir => { let n = 0; try { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); n += e.isDirectory() ? size(f) : e.isFile() ? fs.statSync(f).size : 0; } } catch {} return n; };
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      const dir = path.join(root, entry.name);
      if (entry.isSymbolicLink() || !entry.isDirectory()) { result.skipped++; continue; }
      try {
        if (Date.now() - fs.statSync(dir).mtimeMs < grace || workspaceReferenced(dir)) { result.skipped++; continue; }
        const bytes = size(dir);
        fs.rmSync(dir, { recursive: true, force: true }); result.cleaned++; result.bytes += bytes;
      } catch (error) { result.errors.push(`${entry.name}：${error.message}`); }
    }
    return result;
  }
  return { isReferenced, cleanupOrphanProjects };
}
