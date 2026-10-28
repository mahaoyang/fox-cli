import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { listPackage } = require('@electron/asar');
const root = path.resolve('dist/win-unpacked/resources');
const backend = path.join(root, 'backend');
for (const file of ['server.mjs', 'node-linux', 'package.json', 'server', 'shared', 'public']) {
  await fs.access(path.join(backend, file));
}
const header = Buffer.alloc(4);
const binary = await fs.open(path.join(backend, 'node-linux'));
try { await binary.read(header); } finally { await binary.close(); }
assert.equal(header.toString('hex'), '7f454c46', 'WSL Node 必须为 Linux ELF');
for (const file of ['backend', 'node_modules', 'test', '.git']) {
  assert.equal(await fs.access(path.join(backend, file)).then(() => true, () => false), false, `后端包含多余目录：${file}`);
}
const files = listPackage(path.join(root, 'app.asar'));
assert.ok(files.includes('/electron/main.cjs'));
assert.ok(files.includes('/electron/runtime.cjs'));
assert.ok(!files.some(file => /\/(node_modules|test|\.desktop)\//.test(file)), '应用归档包含开发文件');
console.log('Windows 资源校验通过：Electron 启动器、单层后端、Linux Node，无开发依赖。');
