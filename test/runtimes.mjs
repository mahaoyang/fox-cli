import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { RuntimeManager, extractBinaries } from '../runtimes.mjs';
function tar(files) {
  const blocks = [];
  for (const [name, content, type = '0'] of files) {
    const data = Buffer.from(content), header = Buffer.alloc(512);
    header.write(name); header.write(data.length.toString(8).padStart(11, '0'), 124); header.write(type, 156);
    blocks.push(header, data, Buffer.alloc((512 - data.length % 512) % 512));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-runtimes-'));
let version = '1.0.0', corrupt = false, fail = false, downloads = 0, checks = 0;
const check = v => { assert.ok(v); checks++; };
const archive = () => tar([
  ['kirocli/bin/kiro-cli', `#!/bin/sh\nif [ "$1" = "acp" ]; then echo agent-engine; else echo kiro-cli ${version}; fi\n`],
  ['kirocli/bin/kiro-cli-chat', '#!/bin/sh\necho agent-engine\n'],
  ['../../escape', 'bad'], ['kirocli/bin/symlink', '/tmp/escape', '2'],
]);
const fetcher = async url => {
  if (fail) throw new Error('offline');
  const data = archive();
  if (url.endsWith('manifest.json')) return Response.json({ version, packages: [{ fileType: 'tarGz', architecture: 'x86_64', targetTriple: 'x86_64-unknown-linux-musl', download: `${version}/test.tar.gz`, sha256: corrupt ? '0'.repeat(64) : createHash('sha256').update(data).digest('hex') }] });
  downloads++; return new Response(data);
};
try {
  const manager = new RuntimeManager(root, { fetcher, platform: 'linux', arch: 'x64' });
  check(manager.status()[0].current === null);
  check(await manager.resolve('kiro-cli', '/external/kiro') === '/external/kiro');
  check(downloads === 0);
  const a = manager.start('kiro-cli'), b = manager.start('kiro-cli'); check(a === b);
  await a; check(downloads === 1); check(manager.status()[0].current === '1.0.0');
  check((await fs.stat(manager.binary('kiro-cli'))).mode & 0o100);
  await assert.rejects(fs.stat(path.join(root, 'escape'))); checks++;
  version = '1.1.0'; await manager.start('kiro-cli');
  check(manager.status()[0].versions.length === 2); check(manager.status()[0].current === version);
  await manager.rollback('kiro-cli', '1.0.0'); check(manager.status()[0].current === '1.0.0');
  const restored = new RuntimeManager(root, { fetcher }); check(restored.status()[0].current === '1.0.0');
  await assert.rejects(manager.rollback('kiro-cli', '../../external')); checks++;
  version = '1.2.0'; corrupt = true;
  await assert.rejects(manager.start('kiro-cli'), /SHA256/); checks++;
  check(manager.status()[0].current === '1.0.0'); check(manager.status()[0].versions.length === 2);
  check(!(await fs.readdir(path.join(root, 'runtimes/kiro-cli'))).some(n => n.startsWith('.download-')));
  corrupt = false; fail = true; await assert.rejects(manager.start('kiro-cli'), /offline/); checks++;
  check(await manager.resolve('kiro-cli') === manager.binary('kiro-cli'));
  await assert.rejects(manager.resolve('unknown')); checks++;
  fail = false;
  const malicious = path.join(root, 'bad.tar.gz'), out = path.join(root, 'unpack'); await fs.mkdir(out);
  await fs.writeFile(malicious, tar([['kiro-cli', '/external/kiro', '2']]));
  await assert.rejects(extractBinaries(malicious, out, ['kiro-cli']), /缺少程序/); checks++;
  await fs.writeFile(malicious, tar([['kiro-cli', 'one'], ['nested/kiro-cli', 'two']]));
  await assert.rejects(extractBinaries(malicious, out, ['kiro-cli']), /重复/); checks++;
  console.log(`PASS: ${checks} runtime assertions; isolation, checksum, atomic activation, rollback, offline reuse, archive safety`);
} finally { await fs.rm(root, { recursive: true, force: true }); }
