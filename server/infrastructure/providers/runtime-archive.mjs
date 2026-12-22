import { pipeline } from 'node:stream/promises';
import fs from 'node:fs';
import path from 'node:path';
import { createGunzip } from 'node:zlib';

// Extract only regular executable files to fixed destinations; never trust archive paths.
export async function extractBinaries(archive, destination, wanted) {
  let buffer = Buffer.alloc(0), remaining = 0, padding = 0, output = null, total = 0;
  const found = new Set();
  async function extract(chunks) {
    for await (const chunk of chunks) {
      total += chunk.length;
      if (total > 2 * 1024 ** 3) throw new Error('解压大小超出限制');
      buffer = Buffer.concat([buffer, chunk]);
      while (true) {
        if (remaining) {
          const size = Math.min(remaining, buffer.length);
          if (!size) break;
          if (output) await output.write(buffer.subarray(0, size));
          buffer = buffer.subarray(size); remaining -= size;
          if (remaining) break;
          if (output) { await output.close(); output = null; }
        }
        if (padding) { const size = Math.min(padding, buffer.length); buffer = buffer.subarray(size); padding -= size; if (padding) break; }
        if (buffer.length < 512) break;
        const header = buffer.subarray(0, 512); buffer = buffer.subarray(512);
        if (header.every(b => b === 0)) continue;
        const text = (start, end) => header.subarray(start, end).toString().split('\0')[0];
        const size = parseInt(text(124, 136).trim() || '0', 8);
        if (!Number.isSafeInteger(size) || size < 0 || size > 1024 ** 3) throw new Error('无效的压缩包');
        remaining = size; padding = (512 - size % 512) % 512;
        const name = path.posix.basename(text(0, 100));
        if (wanted.includes(name) && [0, 48].includes(header[156])) {
          if (found.has(name) || !size) throw new Error('压缩包包含重复或空程序');
          found.add(name); output = await fs.promises.open(path.join(destination, name), 'wx', 0o700);
        }
      }
    }
    if (remaining || padding || output) throw new Error('压缩包不完整');
    if (!found.has(wanted[0])) throw new Error('压缩包缺少程序');
  }
  try {
    await pipeline(fs.createReadStream(archive), createGunzip(), extract);
    return found;
  } finally { if (output) await output.close(); }
}
