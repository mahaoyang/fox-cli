import fs from 'node:fs';
import path from 'node:path';

export function syncDirectory(directory) {
  const descriptor = fs.openSync(directory, 'r');
  try { fs.fsyncSync(descriptor); }
  finally { fs.closeSync(descriptor); }
}

export function writeAtomic(file, data, durable = false) {
  const temporary = file + '.tmp';
  fs.writeFileSync(temporary, data, { mode: 0o600, flush: durable });
  fs.renameSync(temporary, file);
  if (durable) syncDirectory(path.dirname(file));
}
