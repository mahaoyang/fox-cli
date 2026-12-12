import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export function syncDirectory(directory) {
  // Node cannot open directory handles for fsync on Windows.
  if (process.platform === 'win32') return;
  const descriptor = fs.openSync(directory, 'r');
  try { fs.fsyncSync(descriptor); }
  finally { fs.closeSync(descriptor); }
}

export function writeAtomic(file, data, durable = false) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, data, { flag: 'wx', mode: 0o600, flush: durable });
    fs.renameSync(temporary, file);
  } catch (error) {
    try { fs.rmSync(temporary, { force: true }); } catch {}
    throw error;
  }
  if (durable) syncDirectory(path.dirname(file));
}
