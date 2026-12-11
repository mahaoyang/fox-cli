import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import os from 'node:os';
import path from 'node:path';
import { createZip, openZipFile, prepareStoredZip, readZip } from '../server/infrastructure/files/zip.mjs';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-zip-test-'));
try {
  const zipPath = path.join(dir, 'backup.zip');
  const target = path.join(dir, 'asset');
  const data = Buffer.from('new asset '.repeat(1024));
  const zip = createZip([{ name: 'asset', data }, { name: 'empty', data: '' }]);
  const central = zip.readUInt32LE(zip.length - 6);
  const damaged = Buffer.from(zip);
  damaged.writeUInt32LE(0, central + 16);
  await fs.writeFile(zipPath, damaged);
  await fs.writeFile(target, 'existing');
  let archive = await openZipFile(zipPath);
  try {
    await assert.rejects(archive.readEntry(archive.entries[0], 100), /条目过大/);
    await assert.rejects(archive.extractEntryToFile(archive.entries[0], target), /校验失败/);
    assert.equal(await fs.readFile(target, 'utf8'), 'existing');
    assert.deepEqual((await fs.readdir(dir)).sort(), ['asset', 'backup.zip']);
  } finally {
    await archive.close();
  }

  await fs.writeFile(zipPath, zip);
  archive = await openZipFile(zipPath);
  try {
    await archive.extractEntryToFile(archive.entries[0], target);
    assert.deepEqual(await fs.readFile(target), data);
    await archive.extractEntryToFile(archive.entries[1], target);
    assert.equal((await fs.stat(target)).size, 0);
  } finally {
    await archive.close();
  }
  const streamed = await prepareStoredZip([{ name: 'manifest.json', data: Buffer.from('{}') }]);
  await pipeline(streamed.stream(), createWriteStream(zipPath));
  assert.equal((await fs.stat(zipPath)).size, streamed.length);
  assert.equal(readZip(await fs.readFile(zipPath))[0].data.toString(), '{}');

  const source = path.join(dir, 'source');
  await fs.writeFile(source, data);
  const fileArchive = await prepareStoredZip([{ name: 'assets/头像.bin', filePath: source }]);
  await pipeline(fileArchive.stream(), createWriteStream(zipPath));
  assert.equal((await fs.stat(zipPath)).size, fileArchive.length);
  archive = await openZipFile(zipPath);
  try {
    assert.equal(archive.entries[0].name, 'assets/头像.bin');
    assert.deepEqual(await archive.readEntry(archive.entries[0], data.length), data);
  } finally {
    await archive.close();
  }

  await fs.truncate(source, 1);
  await assert.rejects(pipeline(fileArchive.stream(), createWriteStream(zipPath)), /发生变化/);
  console.log('PASS streamed ZIP export, size and CRC verification, and safe failure on truncation');
} finally {
  await fs.rm(dir, { recursive: true, force: true });
}
