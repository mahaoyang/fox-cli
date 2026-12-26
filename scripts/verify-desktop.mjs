import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { listPackage } = require('@electron/asar');
const { NtExecutable, NtExecutableResource } = require('pe-library');
const project = JSON.parse(await fs.readFile(path.resolve('package.json'), 'utf8'));

function verifyWindowsIcons(file) {
  const executable = NtExecutable.from(require('node:fs').readFileSync(file));
  const resources = NtExecutableResource.from(executable);
  const iconImages = resources.entries.filter(entry => entry.type === 3);
  const iconGroups = resources.entries.filter(entry => entry.type === 14);
  assert.ok(iconGroups.length, `${path.basename(file)} 缺少 Windows 图标组资源`);
  for (const group of iconGroups) {
    const data = Buffer.from(group.bin);
    assert.ok(data.length >= 6 && data.readUInt16LE(0) === 0 && data.readUInt16LE(2) === 1, `${path.basename(file)} 的图标组格式无效`);
    const count = data.readUInt16LE(4);
    assert.ok(count > 0 && data.length >= 6 + count * 14, `${path.basename(file)} 的图标组条目无效`);
    for (let i = 0; i < count; i++) {
      const at = 6 + i * 14;
      const imageId = data.readUInt16LE(at + 12);
      const image = iconImages.find(entry => entry.id === imageId);
      assert.ok(image, `${path.basename(file)} 的图标帧 ${imageId} 丢失`);
      const dib = Buffer.from(image.bin);
      assert.ok(dib.length >= 40 && dib.readUInt32LE(0) >= 40, `${path.basename(file)} 的图标帧 ${imageId} 不是标准 DIB`);
      assert.notEqual(dib.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${path.basename(file)} 仍包含 PNG 压缩图标帧`);
      const width = dib.readInt32LE(4), height = dib.readInt32LE(8) / 2;
      const pixels = dib.readUInt32LE(0);
      const mask = pixels + width * height * 4;
      const stride = Math.ceil(width / 32) * 4;
      assert.equal(dib.readUInt16LE(14), 32, '图标必须包含透明通道');
      for (const y of [0, height - 1]) {
        for (const x of [0, width - 1]) {
          assert.equal(dib[pixels + (y * width + x) * 4 + 3], 0, '图标四角必须透明');
          assert.ok(dib[mask + y * stride + (x >> 3)] & (0x80 >> (x & 7)), '图标透明掩码缺少圆角');
        }
      }
    }
  }
}

const outputDir = path.resolve(process.env.FOX_WIN_BUILD_DIR || 'release/windows');
const unpacked = path.join(outputDir, 'win-unpacked');
const root = path.join(unpacked, 'resources');
const backend = path.join(root, 'backend');
for (const file of ['server.mjs', 'files.pack.json', 'node-linux', 'package.json', 'server', 'shared', 'public']) {
  await fs.access(path.join(backend, file));
}
// Verify the same wheel exercised by the release preflight made it into the Windows payload.
const wheelDir = path.join('vendor', 'channel-bridge');
const wheels = async dir => (await fs.readdir(dir)).filter(name => name.endsWith('.whl'));
const [wheel] = await wheels(wheelDir);
assert.ok(wheel, '缺少频道工具安装包');
assert.deepEqual(await wheels(path.join(backend, wheelDir)), [wheel], '安装包内频道工具版本不一致');
const wheelPath = path.join(wheelDir, wheel);
assert.ok((await fs.readFile(wheelPath)).equals(await fs.readFile(path.join(backend, wheelPath))), '频道工具文件不一致');
const header = Buffer.alloc(4);
const binary = await fs.open(path.join(backend, 'node-linux'));
try { await binary.read(header); } finally { await binary.close(); }
assert.equal(header.toString('hex'), '7f454c46', 'WSL Node 必须为 Linux ELF');
for (const file of ['backend', 'node_modules', 'test', '.git']) {
  assert.equal(await fs.access(path.join(backend, file)).then(() => true, () => false), false, `后端包含多余目录：${file}`);
}
const files = listPackage(path.join(root, 'app.asar')).map(file => file.replaceAll('\\', '/'));
assert.ok(files.includes('/electron/main.cjs'));
for (const file of ['runtime.cjs', 'app-update.cjs', 'update-ipc.cjs', 'install-update.ps1']) {
  assert.ok(files.includes(`/electron/${file}`), `应用归档缺少 ${file}`);
}
for (const file of ['shared/app-info.cjs', 'server/infrastructure/system/app-update.cjs']) {
  assert.ok(files.includes(`/${file}`), `应用归档缺少 ${file}`);
  await fs.access(path.join(backend, file));
}
const backendPackage = JSON.parse(await fs.readFile(path.join(backend, 'package.json'), 'utf8'));
assert.equal(backendPackage.version, project.version, '后端版本与安装包必须一致');
assert.ok(!files.some(file => /\/(node_modules|test|\.desktop)\//.test(file)), '应用归档包含开发文件');
verifyWindowsIcons(path.join(unpacked, 'Fox CLI.exe'));
verifyWindowsIcons(path.join(outputDir, `Fox CLI Setup ${project.version}.exe`));
console.log('Windows 资源校验通过：应用与安装器含标准 DIB 图标，Electron 启动器、单层后端、Linux Node，无开发依赖。');
