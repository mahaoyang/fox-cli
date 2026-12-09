import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

// Backing store for history paged out of the context. When it is full the oldest
// pages are deleted, which is where forgetting becomes permanent.
const MAX_PAGES = 200;
const MAX_BYTES = 20 * 1024 * 1024;

export function createPageStore(directory, limits = {}) {
  const maxPages = limits.pages ?? MAX_PAGES, maxBytes = limits.bytes ?? MAX_BYTES;
  function reclaim() {
    const pages = fs.readdirSync(directory).map(name => {
      const file = path.join(directory, name), stat = fs.statSync(file);
      return { file, size: stat.size, time: stat.mtimeMs };
    }).sort((a, b) => b.time - a.time);
    let bytes = 0;
    pages.forEach((page, index) => {
      bytes += page.size;
      if (index && (index >= maxPages || bytes > maxBytes)) fs.rmSync(page.file, { force: true });
    });
  }
  return {
    write(content) {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      const file = path.join(directory, `${createHash('sha256').update(content).digest('hex').slice(0, 16)}.txt`);
      fs.writeFileSync(file, content, { mode: 0o600 });
      reclaim();
      return file;
    },
    remove: file => { if (path.dirname(file) === directory) fs.rmSync(file, { force: true }); },
    drop: () => fs.rmSync(directory, { recursive: true, force: true }),
  };
}
