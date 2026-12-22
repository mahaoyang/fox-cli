import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { downloadPackage } from '../server/infrastructure/providers/runtime-download.mjs';
import { RuntimeManager } from '../server/infrastructure/providers/runtimes.mjs';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-resume-'));
const data = Buffer.from('official-runtime-fixture');
const release = { url: 'https://example.invalid/runtime', sha256: createHash('sha256').update(data).digest('hex') };
const file = path.join(root, 'package.part');
try {
  fs.writeFileSync(file, data.subarray(0, 7));
  const manager = new RuntimeManager(root, { fetcher: async (url, options) => {
    assert.equal(options.headers.Range, 'bytes=7-');
    return new Response(data.subarray(7), { status: 206, headers: { 'content-range': `bytes 7-${data.length - 1}/${data.length}` } });
  } });
  await downloadPackage(manager.fetch, release, file, {});
  assert.deepEqual(fs.readFileSync(file), data);
  // A completed cache needs no network request.
  manager.fetch = async () => { throw new Error('unexpected network'); };
  await downloadPackage(manager.fetch, release, file, {});
  // Servers that ignore Range must replace, rather than append to, the partial file.
  fs.writeFileSync(file, data.subarray(0, 4));
  manager.fetch = async () => new Response(data);
  await downloadPackage(manager.fetch, release, file, {});
  assert.deepEqual(fs.readFileSync(file), data);
  // Failed attempts retain the previous bytes, including across downloader instances.
  fs.writeFileSync(file, data.subarray(0, 5));
  let attempts = 0;
  manager.fetch = async () => { attempts++; throw new Error('offline'); };
  await assert.rejects(downloadPackage(manager.fetch, release, file, {}), /offline/);
  assert.equal(attempts, 3);
  assert.deepEqual(fs.readFileSync(file), data.subarray(0, 5));
  console.log('PASS download resume, completed cache, Range fallback and retained progress after retries');
} finally { fs.rmSync(root, { recursive: true, force: true }); }
