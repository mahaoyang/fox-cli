import fs from 'node:fs';
import path from 'node:path';
import { readdir, readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';

const MAX_PAGES = 200;
const MAX_BYTES = 20 * 1024 * 1024;
const PAGE_NAME = /^[0-9a-f]{16}\.txt$/;
const TEMP_NAME = /^\.[0-9a-f-]{36}\.tmp$/;

export function createPageStore(directory, { pages = MAX_PAGES, bytes = MAX_BYTES } = {}) {
  let dirty = false;
  return {
    write(content) {
      if (Buffer.byteLength(content) > bytes) throw new Error('DeepSeek 历史页超过存储上限');
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      const file = path.join(directory, `${createHash('sha256').update(content).digest('hex').slice(0, 16)}.txt`);
      dirty = true;
      const temporary = path.join(directory, `.${randomUUID()}.tmp`);
      try {
        fs.writeFileSync(temporary, content, { mode: 0o600, flag: 'wx' });
        fs.renameSync(temporary, file);
      } finally {
        fs.rmSync(temporary, { force: true });
      }
      return file;
    },
    reclaim() {
      if (!dirty) return;
      const files = [];
      for (const name of fs.readdirSync(directory)) {
        if (!PAGE_NAME.test(name) && !TEMP_NAME.test(name)) continue;
        const file = path.join(directory, name);
        const stat = fs.lstatSync(file);
        if (!stat.isFile()) continue;
        if (TEMP_NAME.test(name)) {
          fs.rmSync(file, { force: true });
          continue;
        }
        files.push({ file, size: stat.size, time: stat.mtimeMs });
      }
      files.sort((a, b) => b.time - a.time);
      let count = 0, used = 0;
      for (const page of files) {
        if (count >= pages || used + page.size > bytes) {
          fs.rmSync(page.file, { force: true });
        } else {
          count++;
          used += page.size;
        }
      }
      dirty = false;
    },
    async search(query, signal) {
      const words = query.toLowerCase().trim().split(/\s+/);
      let entries;
      try { entries = await readdir(directory, { withFileTypes: true }); }
      catch (error) { if (error.code === 'ENOENT') return []; throw error; }
      const results = [];
      for (const entry of entries) {
        signal.throwIfAborted();
        if (!entry.isFile() || !PAGE_NAME.test(entry.name)) continue;
        const file = path.join(directory, entry.name);
        let content;
        try { content = await readFile(file, { encoding: 'utf8', signal }); }
        catch (error) { if (error.code === 'ENOENT') continue; throw error; }
        const lower = content.toLowerCase();
        if (!words.every(word => lower.includes(word))) continue;
        const start = lower.indexOf(words[0]);
        results.push({ file, excerpt: content.slice(Math.max(0, start - 150), start + 350) });
        if (results.length === 8) break;
      }
      return results;
    },
    drop: () => fs.rmSync(directory, { recursive: true, force: true }),
  };
}
