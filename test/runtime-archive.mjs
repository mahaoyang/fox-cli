// Archive problems must reject the install, never escape as an unhandled stream error.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { extractBinaries } from '../server/infrastructure/providers/runtime-archive.mjs';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-archive-'));
const data = Buffer.alloc(200_000, 'fox');
const header = Buffer.alloc(512);
header.write('pkg/tool'); header.write(data.length.toString(8).padStart(11, '0'), 124); header.write('0', 156);
const archive = gzipSync(Buffer.concat([header, data, Buffer.alloc(512 - data.length % 512 + 1024)]), { level: 0 });
const extract = async (name, content) => {
  const file = path.join(root, name + '.tgz'), out = path.join(root, name);
  await fs.mkdir(out);
  if (content) await fs.writeFile(file, content);
  await extractBinaries(file, out, ['tool']);
  return fs.readFile(path.join(out, 'tool'));
};
try {
  assert.deepEqual(await extract('good', archive), data);
  await assert.rejects(extract('missing'), { code: 'ENOENT' });
  await assert.rejects(extract('truncated', archive.subarray(0, 100_000)), { code: 'Z_BUF_ERROR' });
  await assert.rejects(extract('corrupt', Buffer.from('not a gzip file')), { code: 'Z_DATA_ERROR' });
  await assert.rejects(extract('incomplete', gzipSync(Buffer.concat([header, data.subarray(0, 1000)]))), /压缩包不完整/);
} finally { await fs.rm(root, { recursive: true, force: true }); }
console.log('PASS: runtime archives extract, and unreadable, truncated or corrupt ones reject');
