import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { localPath, webUrl } from '../shared/policies/local-paths.js';
import { openInFileManager } from '../server/infrastructure/files/file-manager.mjs';
for (const [value, expected] of [
  ['/tmp/file.txt:12:3', '/tmp/file.txt'], ['file:///tmp/my%20file.md#L12', '/tmp/my file.md'],
  ['C:\\Projects\\file.js:12', 'C:\\Projects\\file.js'], ['file:///C:/Projects/file.js', 'C:/Projects/file.js'],
  ['src/app.js#L20', 'src/app.js'], ['./folder/file.md:1', './folder/file.md'], ['README.md', 'README.md'],
  ['https://example.com/a.js', null], ['http://localhost:3000', null], ['localhost:3000', null], ['localhost/api', null], ['127.0.0.1:8080/health', null], ['www.example.com/docs', null], ['javascript:alert(1)', null], ['#L20', null],
  ['file:////remote/share/file.txt', null], ['file://remote/share/file.txt', null], ['//remote/share/file.txt', null], ['/tmp/bad%00.txt', null],
]) assert.equal(localPath(value), expected, value);
for (const [value, expected] of [
  ['https://example.com/a.js', 'https://example.com/a.js'],
  ['http://localhost:3000', 'http://localhost:3000/'],
  ['localhost:3000', 'http://localhost:3000/'],
  ['localhost:5173/app?a=1#top', 'http://localhost:5173/app?a=1#top'],
  ['localhost/api', 'http://localhost/api'],
  ['127.0.0.1:8080/health', 'http://127.0.0.1:8080/health'],
  ['[::1]:3000', 'http://[::1]:3000/'],
  ['www.example.com/docs', 'https://www.example.com/docs'],
  ['file:///tmp/a.txt', null],
  ['src/app.js#L20', null],
  ['javascript:alert(1)', null],
]) assert.equal(webUrl(value), expected, value);
assert.equal(localPath('const x = 1', { inline: true }), null);
assert.equal(localPath('/tmp/file.js', { inline: true }), '/tmp/file.js');
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-paths-'));
const calls = [];
const launch = (command, args, options) => {
  calls.push({ command, args, options });
  const child = new EventEmitter(); child.unref = () => {}; queueMicrotask(() => child.emit('spawn')); return child;
};
try {
  const file = path.join(dir, 'a $` file.txt'); await fs.writeFile(file, 'test');
  assert.equal(await openInFileManager('a%20%24%60%20file.txt:12', { cwd: dir, launch, platform: 'linux', distro: '' }), dir);
  assert.equal(calls[0].command, 'xdg-open'); assert.deepEqual(calls[0].args, [dir]);
  assert.equal(calls[0].options.shell, undefined, 'never invoke a shell');
  await openInFileManager(dir, { cwd: dir, launch, platform: 'darwin', distro: '' });
  assert.deepEqual(calls.at(-1).args, ['--', dir]);
  await openInFileManager(file, { cwd: dir, launch, platform: 'linux', distro: 'Ubuntu' });
  assert.equal(calls.at(-1).command, 'explorer.exe');
  assert.ok(calls.at(-1).args[0].startsWith('\\\\wsl.localhost\\Ubuntu\\'));
  await assert.rejects(openInFileManager('https://example.com/a', { cwd: dir, launch }), /路径无效/);
  await assert.rejects(openInFileManager('./missing', { cwd: dir, launch }), /不存在/);
  const relative = 'publish/01_成片/测试 标题，做了什么？.mp4';
  assert.equal(localPath(relative, { inline: true }), relative);
  const episode = {
    selectedTools: ['studio'], channelId: 'one', env: { VIDEO_STUDIO_EPISODES_ROOT: dir },
    listTools: async () => [{ id: 'studio', name: 'video-studio', exists: true }],
  };
  const reveal = options => openInFileManager(relative, { cwd: dir, launch, platform: 'linux', distro: '', episode: { ...episode, ...options } });
  async function createVideo(folder) {
    const root = path.join(dir, folder);
    const target = path.join(root, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(path.join(root, 'project.json'), '{}');
    await fs.writeFile(target, '');
    return path.dirname(target);
  }
  const archived = await createVideo('archive/one/2026/old');
  await createVideo('active/two/other');
  assert.equal(await reveal(), archived);
  const active = await createVideo('active/one/current');
  assert.equal(await reveal(), active);
  await assert.rejects(reveal({ selectedTools: ['other'] }), /不存在/);
  await assert.rejects(reveal({ channelId: undefined }), /多个视频项目/);
  const duplicate = await createVideo('active/one/duplicate');
  await assert.rejects(reveal(), error => {
    assert.deepEqual(error.candidates, [active, duplicate].map(folder => path.join(folder, path.basename(relative))).sort());
    return true;
  });
  const local = await createVideo('.');
  assert.equal(await reveal(), local);
} finally { await fs.rm(dir, { recursive: true, force: true }); }
console.log('PASS: local file URLs, Windows/relative paths, line references, URL rejection and file-manager directory reveal without shell execution');
