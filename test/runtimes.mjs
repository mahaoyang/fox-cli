import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { RuntimeManager } from '../server/infrastructure/providers/runtimes.mjs';
import { extractBinaries } from '../server/infrastructure/providers/runtime-archive.mjs';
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
  // Legacy companions exist only in the first release. Later releases use one binary.
  ...(version === '1.0.0' ? [
    ['kirocli/bin/kiro-cli-chat', '#!/bin/sh\nexit 99\n'],
    ['kirocli/bin/kiro-cli-term', '#!/bin/sh\necho terminal\n'],
  ] : []),
  ['../../escape', 'bad'], ['kirocli/bin/symlink', '/tmp/escape', '2'],
]);
const fetcher = async url => {
  if (fail) throw new Error('offline');
  const data = archive();
  if (url.endsWith('manifest.json')) return Response.json({ version, packages: [{ fileType: 'tarGz', architecture: 'x86_64', targetTriple: 'x86_64-unknown-linux-musl', download: `${version}/test.tar.gz`, sha256: corrupt ? '0'.repeat(64) : createHash('sha256').update(data).digest('hex') }] });
  downloads++; return new Response(data);
};
try {
  const manager = new RuntimeManager(root, { runtimeProbe: async () => {}, fetcher, platform: 'linux', arch: 'x64', findSystemBinary: () => null });
  check(manager.status()[0].current === null);
  check(await manager.resolve('kiro-cli', '/external/kiro') === '/external/kiro');
  check(downloads === 0);
  const a = manager.start('kiro-cli'), b = manager.start('kiro-cli'); check(a === b);
  await a; check(downloads === 1); check(manager.status()[0].current === '1.0.0');
  check((await fs.stat(manager.binary('kiro-cli'))).mode & 0o100);
  await assert.rejects(fs.stat(path.join(root, 'escape'))); checks++;
  version = '1.1.0'; await manager.start('kiro-cli');
  await assert.rejects(fs.stat(path.join(path.dirname(manager.binary('kiro-cli')), 'kiro-cli-chat'))); checks++;
  check(manager.status()[0].versions.length === 1); check(manager.status()[0].current === version);
  await assert.rejects(fs.stat(path.join(root, 'runtimes/kiro-cli/1.0.0'))); checks++;
  const restored = new RuntimeManager(root, { runtimeProbe: async () => {}, fetcher }); check(restored.status()[0].current === '1.1.0');
  await assert.rejects(manager.rollback('kiro-cli', '../../external')); checks++;
  version = '1.2.0'; corrupt = true;
  await assert.rejects(manager.start('kiro-cli'), /SHA256/); checks++;
  check(manager.status()[0].current === '1.1.0'); check(manager.status()[0].versions.length === 1);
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
  // A working --version is insufficient: tool hosts are separate release assets.
  const codexDir = path.join(root, 'runtimes/codex/0.165.0'); await fs.mkdir(codexDir, { recursive: true });
  await fs.writeFile(path.join(codexDir, 'codex'), 'main');
  let companionDownloads = 0;
  const companion = tar([['codex-code-mode-host-x86_64-unknown-linux-musl', '#!/bin/sh\necho host-ready\n']]);
  const codexManager = new RuntimeManager(root, { runtimeProbe: async () => {}, platform: 'linux', arch: 'x64', fetcher: async url => {
    if (url.includes('api.github.com')) return Response.json({ tag_name: 'rust-v0.165.0', assets: [
      { name: 'codex-x86_64-unknown-linux-musl.tar.gz', browser_download_url: 'https://github.com/openai/codex/releases/download/rust-v0.165.0/main', digest: 'sha256:' + '0'.repeat(64) },
      { name: 'codex-code-mode-host-x86_64-unknown-linux-musl.tar.gz', browser_download_url: 'https://github.com/openai/codex/releases/download/rust-v0.165.0/host', digest: 'sha256:' + createHash('sha256').update(companion).digest('hex') }
    ] });
    companionDownloads++; return new Response(companion);
  }, findSystemBinary: () => null });
  codexManager.records.codex = { current: '0.165.0', versions: [{ version: '0.165.0' }] };
  await Promise.all([codexManager.resolve('codex'), codexManager.resolve('codex')]);
  check(companionDownloads === 1);
  check((await fs.stat(path.join(codexDir, 'codex-code-mode-host'))).mode & 0o100);
  await codexManager.resolve('codex'); check(companionDownloads === 1);
  await fs.unlink(path.join(codexDir, 'codex-code-mode-host'));
  await codexManager.resolve('codex'); check(companionDownloads === 2);
  fail = false; corrupt = false; version = '1.3.0';
  manager.probe = async () => { throw new Error('protocol incompatible'); };
  await assert.rejects(manager.start('kiro-cli'), /protocol incompatible/); checks++;
  check(manager.records['kiro-cli'].current === '1.1.0');
  check(!manager.records['kiro-cli'].versions.some(v => v.version === '1.3.0'));
  manager.probe = async () => {};
  for (const next of ['1.2.0', '1.3.0', '1.4.0']) { version = next; await manager.start('kiro-cli'); }
  check(manager.records['kiro-cli'].versions.length === 1);
  check(manager.records['kiro-cli'].current === '1.4.0');
  check(!manager.records['kiro-cli'].versions.some(v => v.version === '1.0.0'));
  await assert.rejects(fs.stat(path.join(root, 'runtimes/kiro-cli/1.0.0'))); checks++;
  await assert.rejects(fs.stat(path.join(root, 'runtimes/kiro-cli/1.3.0'))); checks++;
  const four = new RuntimeManager(path.join(root, 'four'), { fetcher: async () => { throw new Error('no download'); } });
  four.records.codex = { current: '6.0.0', validatedVersions: ['3.0.0', '2.0.0'], userVersions: ['6.0.0', '5.0.0'], versions: ['1.0.0', '2.0.0', '3.0.0', '4.0.0', '5.0.0', '6.0.0'].map(version => ({ version })) };
  four.prune('codex');
  assert.deepEqual(four.records.codex.versions.map(v => v.version), ['6.0.0']); checks++;
  const updateQueries = [];
  four.release = async name => { updateQueries.push(name); return { version: '7.0.0' }; };
  await four.checkUpdates();
  assert.deepEqual(updateQueries.sort(), ['agy', 'claude', 'codex', 'kiro-cli', 'sing-box']); checks++;
  check(four.status().every(r => r.latest.version === '7.0.0'));
  check(four.records.codex.current === '6.0.0');
  manager.inUse = name => name === 'kiro-cli';
  version = '1.5.0'; await manager.start('kiro-cli');
  check(manager.records['kiro-cli'].versions.length === 2);
  check(manager.cleanup('versions').skipped === 1);
  check(manager.records['kiro-cli'].versions.length === 2);
  await manager.rollback('kiro-cli', '1.4.0');
  manager.inUse = () => false;
  check(manager.cleanup('versions').cleaned === 1);
  check(manager.records['kiro-cli'].versions.length === 1);
  check(manager.records['kiro-cli'].current === '1.4.0');
  const parent = path.join(root, 'runtimes/kiro-cli');
  check(!(await fs.readdir(parent)).some(n => n.startsWith('.package-')));
  await fs.mkdir(path.join(parent, '.download-interrupted'));
  await fs.writeFile(path.join(parent, '.download-interrupted/package.zip'), 'partial');
  await fs.writeFile(path.join(parent, '.package-1.4.0-' + 'a'.repeat(64)), 'cached');
  await fs.mkdir(path.join(parent, '1.4.0/.companions-interrupted'));
  manager.jobs.set('kiro-cli', Promise.resolve());
  check(manager.cleanup('packages').skipped === 1);
  manager.jobs.delete('kiro-cli');
  check(manager.cleanup('packages').cleaned === 3);
  check(manager.cleanup('packages').cleaned === 0);
  check(await manager.resolve('kiro-cli') === manager.binary('kiro-cli'));
  manager.inUse = () => true;
  assert.throws(() => manager.uninstall('kiro-cli'), /正在使用/); checks++;
  manager.inUse = () => false;
  const downloadsBeforeUninstall = downloads;
  manager.uninstall('kiro-cli');
  check(!manager.records['kiro-cli']);
  await assert.rejects(fs.stat(parent)); checks++;
  check(downloads === downloadsBeforeUninstall);
  const untouched = path.join(root, 'unused');
  let queried = false;
  const lazy = new RuntimeManager(untouched, { fetcher: async () => { queried = true; throw new Error('unexpected download'); } });
  const systemBinary = path.join(root, 'sys-codex');
  await fs.writeFile(systemBinary, '#!/bin/sh\necho codex-cli 1.0.0\n', { mode: 0o700 });
  let finishUpdate;
  let reportProgress;
  const systemManager = new RuntimeManager(path.join(root, 'system-fixture'), {
    fetcher,
    findSystemBinary: name => name === 'codex' ? systemBinary : null,
    runSystemUpdate: (_name, _binary, report) => new Promise(resolve => { reportProgress = report; finishUpdate = resolve; }),
  });
  const systemRow = () => systemManager.status().find(row => row.name === 'codex');
  systemManager.release = async () => ({ version: '1.1.0' });
  check(systemRow().systemInstall.version === '1.0.0');
  check((await systemManager.checkUpdates()).map(row => row.name).join(',') === 'kiro-cli,sing-box,codex,claude,agy');
  const upgrading = systemManager.start('codex', { user: true, system: true });
  await Promise.resolve();
  reportProgress('Downloading 48%');
  check(systemRow().busy && systemRow().systemOperation && systemRow().percent === 48);
  reportProgress('Installing 10%');
  check(systemRow().phase === '安装中' && systemRow().percent === 10);
  await fs.writeFile(systemBinary, '#!/bin/sh\necho codex-cli 1.1.0\n');
  finishUpdate();
  await upgrading;
  check(systemRow().systemInstall.version === '1.1.0' && !systemRow().busy && systemRow().versions.length === 0);
  systemManager.uninstall('codex');
  check((await fs.stat(systemBinary)).isFile());
  const userInfo = os.userInfo;
  os.userInfo = () => ({ homedir: root });
  try {
    const bin = path.join(root, '.local', 'bin');
    await fs.mkdir(bin, { recursive: true });
    const binary = path.join(bin, 'sing-box');
    let packageRequests = 0;
    let latest = '1.1.0';
    const packageBytes = () => tar([['sing-box', `#!/bin/sh\necho sing-box version ${latest}\n`]]);
    const shared = new RuntimeManager(path.join(root, 'shared-package'), {
      findSystemBinary: name => name === 'sing-box' ? binary : null,
      fetcher: async () => { packageRequests++; return new Response(packageBytes()); },
    });
    shared.release = async () => ({
      version: latest, url: 'https://example.invalid/package',
      sha256: createHash('sha256').update(packageBytes()).digest('hex'),
    });
    await fs.writeFile(binary, '#!/bin/sh\necho sing-box version 1.0.0\n', { mode: 0o700 });
    const directory = path.join(shared.root, 'sing-box');
    const cachedPackages = async () => (await fs.readdir(directory)).filter(file => file.startsWith('.package-'));
    // System-only update when no managed version exists cleans package immediately
    await shared.start('sing-box', { system: true });
    check(packageRequests === 1);
    check(shared.detectSystem('sing-box').version === latest);
    check((await cachedPackages()).length === 0);
    // resolve() prefers system binary even if a managed version exists
    await shared.start('sing-box', { user: true });
    check(packageRequests === 2);
    check(shared.records['sing-box'].current === latest);
    check(await shared.resolve('sing-box') === binary);
    // cleanupLegacyManaged() removes legacy managed directories and records while leaving system binary untouched
    const legacyCleanup = shared.cleanupLegacyManaged();
    check(legacyCleanup.cleaned === 1 && legacyCleanup.errors.length === 0);
    check(!shared.records['sing-box'] && await fs.stat(directory).then(() => false, () => true));
    check((await fs.stat(binary)).isFile());
    // Order 2: update managed first (retains package because standalone system is still 1.1.0), then update system (both on 1.2.0 -> cleans package immediately)
    latest = '1.2.0';
    await shared.start('sing-box', { user: true });
    check((await cachedPackages()).length === 1);
    // Corrupted cached package falls back to re-downloading cleanly
    await fs.writeFile(path.join(directory, (await cachedPackages())[0]), 'corrupted cached archive');
    await shared.start('sing-box', { system: true });
    check(packageRequests === 4 && shared.detectSystem('sing-box').version === latest);
    check((await cachedPackages()).length === 0);
    // Reverse reuse without corruption: managed 1.3.0 -> system 1.3.0 downloads once and leaves zero package files
    latest = '1.3.0';
    await shared.start('sing-box', { user: true });
    check(packageRequests === 5 && (await cachedPackages()).length === 1);
    await shared.start('sing-box', { system: true });
    check(packageRequests === 5 && shared.detectSystem('sing-box').version === latest);
    check((await cachedPackages()).length === 0);
    // Stale package left for reuse is evicted immediately as soon as checkUpdates() sees a newer version (1.4.0), never hoarding old installers
    latest = '1.4.0';
    await fs.writeFile(binary, '#!/bin/sh\necho sing-box version 1.2.0\n');
    await shared.start('sing-box', { user: true });
    check(packageRequests === 6 && (await cachedPackages()).length === 1);
    latest = '1.5.0';
    await shared.checkUpdates();
    check((await cachedPackages()).length === 0);
    // Managed-only install when system is already up-to-date does not retain any package
    await fs.writeFile(binary, '#!/bin/sh\necho sing-box version 1.5.0\n');
    await shared.start('sing-box', { user: true });
    check(packageRequests === 7 && (await cachedPackages()).length === 0);
    // System uninstall removes ~/.local/bin standalone binary and any legacy managed record
    await shared.uninstallSystem('sing-box');
    check(await fs.stat(binary).then(() => false, () => true));
    check(!shared.records['sing-box']);
    // Fresh system install installs directly into ~/.local/bin when absent
    let installedSystemPath = null;
    const freshSystem = new RuntimeManager(path.join(root, 'fresh-system'), {
      findSystemBinary: name => name === 'sing-box' ? installedSystemPath : null,
      fetcher: async () => new Response(packageBytes()),
    });
    freshSystem.release = shared.release;
    await freshSystem.start('sing-box', { system: true });
    installedSystemPath = binary;
    check((await fs.stat(binary)).isFile());
    check(freshSystem.detectSystem('sing-box')?.version === latest);
    let finishUninstall;
    const pendingUninstall = new Promise(resolve => { finishUninstall = resolve; });
    freshSystem.runSystemUninstall = async (_name, target) => {
      await pendingUninstall;
      await fs.unlink(target);
    };
    const uninstall = freshSystem.uninstallSystem('sing-box');
    try {
      check(freshSystem.status().find(runtime => runtime.name === 'sing-box').busy);
      assert.throws(() => freshSystem.start('sing-box', { system: true }), /等待卸载/);
      await assert.rejects(freshSystem.resolve('sing-box'), /等待卸载/);
      await assert.rejects(freshSystem.uninstallSystem('sing-box'), /等待当前操作/);
    } finally {
      finishUninstall();
      await uninstall;
    }

    installedSystemPath = null;
    const release = await shared.release('sing-box');
    freshSystem.release = async () => {
      await fs.writeFile(binary, 'another installer', { flag: 'wx' });
      return release;
    };
    await assert.rejects(freshSystem.start('sing-box', { system: true }), /安装路径已有程序/);
    assert.equal(await fs.readFile(binary, 'utf8'), 'another installer');
  } finally { os.userInfo = userInfo; }
  lazy.status(); lazy.cleanup('versions'); lazy.cleanup('packages');
  check(!queried);
  check(!(await fs.readdir(path.join(untouched, 'runtimes'))).includes('codex'));
  const outside = path.join(root, 'external'); await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'keep'), 'safe');
  await fs.symlink(outside, path.join(untouched, 'runtimes/codex'));
  assert.ok(lazy.cleanup('packages').errors.some(error => /路径已改变/.test(error))); checks++;
  check(await fs.readFile(path.join(outside, 'keep'), 'utf8') === 'safe');
  console.log(`PASS: ${checks} runtime assertions; isolation, checksum, atomic activation, rollback, offline reuse, archive safety`);
} finally { await fs.rm(root, { recursive: true, force: true }); }
