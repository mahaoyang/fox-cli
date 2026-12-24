import { appendStoredAcpEvent } from '../server/domain/tool-history.mjs';
import { previewMessages } from '../shared/policies/history-preview.js';
import { precedingPaths } from '../shared/policies/tool-paths.js';
import { findEpisodePath } from '../server/infrastructure/tools/episode-path.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { localPath, tokenizePaths, typedPath, webUrl } from '../shared/policies/local-paths.js';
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
const wsl = String.raw`\\wsl.localhost\Ubuntu\home\me\Fox CLI Setup 1.0.1.exe`, chip = file => `⟦路径:${encodeURIComponent(file)}⟧`;
for (const [text, expected] of [
  [wsl, chip(wsl)], ['"C:\\Program Files\\a b.txt"', chip('C:\\Program Files\\a b.txt')], ['/home/me/a.md\n/tmp/日志/', `${chip('/home/me/a.md')}\n⟦目录:${encodeURIComponent('/tmp/日志/')}⟧`],
  ['看下 /home/me/a.md 这个', `看下 ${chip('/home/me/a.md')} 这个`],
  ...['cat /home/me/a.log | grep x', '/api/instances/x.js', '/compact', 'at /home/me/a.js:10:5', 'https://x.com/home/a.md 看'].map(text => [text, text]),
]) assert.equal(tokenizePaths(text), expected, text);
assert.equal(typedPath(`看 ${wsl}`)?.token, chip(wsl));
for (const text of ['cd /home/me/x.md', 'C:\\Program', '/compact']) assert.equal(typedPath(text), null, text);
try {
  const file = path.join(dir, 'a $` file.txt'); await fs.writeFile(file, 'test');
  assert.equal(await openInFileManager('a%20%24%60%20file.txt:12', { cwd: dir, launch, platform: 'linux', distro: '' }), dir);
  assert.equal(calls[0].command, 'xdg-open'); assert.deepEqual(calls[0].args, [dir]);
  assert.equal(calls[0].options.shell, undefined, 'never invoke a shell');
  assert.equal(await openInFileManager(file, { cwd: dir, launch, platform: 'linux', distro: '', openFile: true }), file);
  assert.deepEqual(calls.at(-1).args, [file]);
  await openInFileManager(file, { cwd: dir, launch, platform: 'linux', distro: 'Ubuntu', openFile: true });
  assert.ok(calls.at(-1).command === 'explorer.exe' && calls.at(-1).args[0].endsWith('\\a $` file.txt'));
  await openInFileManager(dir, { cwd: dir, launch, platform: 'darwin', distro: '' });
  assert.deepEqual(calls.at(-1).args, ['--', dir]);
  await openInFileManager(file, { cwd: dir, launch, platform: 'linux', distro: 'Ubuntu' });
  assert.equal(calls.at(-1).command, 'explorer.exe');
  assert.ok(calls.at(-1).args[0].startsWith('\\\\wsl.localhost\\Ubuntu\\'));
  await assert.rejects(openInFileManager('https://example.com/a', { cwd: dir, launch }), /路径无效/);
  await assert.rejects(openInFileManager('./missing', { cwd: dir, launch }), /不存在/);
  const project = path.join(dir, 'external');
  const analysis = path.join(project, 'analysis');
  const second = path.join(dir, 'other', 'analysis');
  await fs.mkdir(analysis, { recursive: true });
  await fs.mkdir(second, { recursive: true });
  const revealAnalysis = hints => openInFileManager('analysis/', { cwd: dir, launch, platform: 'linux', distro: '', hints });
  const events = [];
  const append = update => appendStoredAcpEvent(events, { sessionId: 's', update });
  append({ sessionUpdate: 'tool_call', toolCallId: 'write', rawInput: { content: 'x'.repeat(10000), file_path: path.join(analysis, 'result.json') } });
  append({ sessionUpdate: 'tool_call_update', toolCallId: 'write', status: 'completed' });
  append({ sessionUpdate: 'agent_message_chunk', content: 'analysis/' });
  append({ sessionUpdate: 'user_message_chunk', content: 'next' });
  append({ sessionUpdate: 'tool_call', toolCallId: 'read' });
  append({ sessionUpdate: 'tool_call_update', toolCallId: 'read', locations: [{ path: second }], status: 'completed' });
  append({ sessionUpdate: 'agent_message_chunk', content: 'analysis/' });
  const rows = previewMessages(JSON.parse(JSON.stringify(events)));
  const firstHints = precedingPaths(rows, rows[1]);
  const nextHints = precedingPaths(rows, rows.at(-1));
  assert.equal(await revealAnalysis(firstHints), analysis);
  assert.equal(await revealAnalysis(nextHints), second);
  assert.equal(await revealAnalysis([{ cwd: project }]), analysis);
  assert.equal(await revealAnalysis([{ file: 'external/analysis/result.json' }]), analysis);
  assert.deepEqual(precedingPaths([rows[0], { compaction: true }, rows[1]], rows[1]), []);
  assert.deepEqual(precedingPaths([{ ...rows[0], historyOrigin: 'other' }, rows[1]], rows[1]), []);
  assert.equal(await revealAnalysis([...nextHints, ...firstHints]), second, 'the nearest directory wins without asking');
  assert.equal(await revealAnalysis([{ cwd: project }, { file: second }]), second, 'a path a tool touched beats a guess');
  await assert.rejects(revealAnalysis([{ file: analysis }, { file: second }]), error => {
    assert.deepEqual(error.candidates, [analysis, second].sort());
    return true;
  });
  assert.deepEqual(precedingPaths(rows, rows.at(-1), { session: true }).map(hint => hint.file), [second, path.join(analysis, 'result.json')]);
  assert.equal(await openInFileManager('analysis/', { cwd: dir, launch, platform: 'linux', distro: '', sessionHints: firstHints }), analysis, 'earlier turns still resolve a path');
  await assert.rejects(revealAnalysis([{ file: path.join(project, 'notanalysis/result.json') }]), /不存在/);
  await fs.mkdir(path.join(dir, 'analysis'));
  assert.equal(await revealAnalysis(nextHints), path.join(dir, 'analysis'));
  const relative = 'publish/01_成片/测试 标题，做了什么？.mp4';
  assert.equal(localPath(relative, { inline: true }), relative);
  const episode = {
    selectedTools: ['studio'], channelId: 'one', env: { VIDEO_STUDIO_EPISODES_ROOT: dir },
    listTools: async () => [{ id: 'studio', name: 'video-studio', exists: true }],
  };
  const resolveMountedPath = options => (source, location) => findEpisodePath(source, { ...episode, ...options }, location);
  const reveal = options => openInFileManager(relative, { cwd: dir, launch, platform: 'linux', distro: '', resolveMountedPath: resolveMountedPath(options) });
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
  const projectFolder = path.resolve(active, '../..', 'custom-reports');
  await fs.mkdir(projectFolder);
  assert.equal(await openInFileManager('custom-reports/', { cwd: dir, launch, platform: 'linux', distro: '', resolveMountedPath: resolveMountedPath() }), projectFolder);
  await assert.rejects(reveal({ selectedTools: ['other'] }), /不存在/);
  await assert.rejects(reveal({ channelId: undefined }), /多个视频项目/);
  const duplicate = await createVideo('active/one/duplicate');
  await assert.rejects(reveal(), error => {
    assert.deepEqual(error.candidates, [active, duplicate].map(folder => path.join(folder, path.basename(relative))).sort());
    return true;
  });
  assert.equal(await openInFileManager(relative, { cwd: dir, launch, platform: 'linux', distro: '', resolveMountedPath: resolveMountedPath(), sessionHints: [{ cwd: path.join(dir, 'active/one/duplicate') }] }), duplicate, 'the project last worked in wins');
  const local = await createVideo('.');
  assert.equal(await reveal(), local);
} finally { await fs.rm(dir, { recursive: true, force: true }); }
console.log('PASS: local file URLs, Windows/relative paths, line references, URL rejection and file-manager directory reveal without shell execution');
