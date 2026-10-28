import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

const source = path.resolve('build/fox.ico');
const destination = path.resolve('build/fox-win.ico');
const ico = await fs.readFile(source);
if (ico.readUInt16LE(0) !== 0 || ico.readUInt16LE(2) !== 1) throw new Error('Windows 图标源文件格式错误');
const count = ico.readUInt16LE(4);
if (!count) throw new Error('Windows 图标源文件没有图像帧');

const frames = [];
for (let i = 0; i < count; i++) {
  const entry = 6 + i * 16;
  const width = ico[entry] || 256;
  const height = ico[entry + 1] || 256;
  const size = ico.readUInt32LE(entry + 8);
  const offset = ico.readUInt32LE(entry + 12);
  if (offset + size > ico.length) throw new Error(`Windows 图标第 ${i + 1} 帧超出文件范围`);

  const decoded = spawnSync('ffmpeg', [
    '-v', 'error', '-i', source, '-map', `0:v:${i}`, '-frames:v', '1',
    '-f', 'rawvideo', '-pix_fmt', 'bgra', 'pipe:1'
  ], { encoding: null, maxBuffer: 4 * 1024 * 1024 });
  if (decoded.error) throw new Error(`无法运行 ffmpeg 解码 Windows 图标：${decoded.error.message}`);
  if (decoded.status !== 0) throw new Error(`无法解码 Windows 图标第 ${i + 1} 帧：${decoded.stderr.toString()}`);
  const pixels = decoded.stdout;
  if (pixels.length !== width * height * 4) throw new Error(`Windows 图标第 ${i + 1} 帧尺寸不匹配`);
  const dibPixels = Buffer.allocUnsafe(pixels.length);
  const rowBytes = width * 4;
  for (let y = 0; y < height; y++) {
    pixels.copy(dibPixels, (height - 1 - y) * rowBytes, y * rowBytes, (y + 1) * rowBytes);
  }

  // Use classic BMP-backed ICO frames. This avoids PNG-compressed RT_ICON
  // resources, which the Wine + NSIS build path has produced but Win11 Explorer
  // fails to render for the generated setup executable.
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(width, 4);
  header.writeInt32LE(height * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(dibPixels.length, 20);
  const mask = Buffer.alloc(Math.ceil(width / 32) * 4 * height);
  frames.push({ width, height, data: Buffer.concat([header, dibPixels, mask]) });
}

const directorySize = 6 + frames.length * 16;
let offset = directorySize;
const directory = Buffer.alloc(directorySize);
directory.writeUInt16LE(0, 0);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(frames.length, 4);
for (let i = 0; i < frames.length; i++) {
  const { width, height, data } = frames[i];
  const entry = 6 + i * 16;
  directory[entry] = width === 256 ? 0 : width;
  directory[entry + 1] = height === 256 ? 0 : height;
  directory[entry + 2] = 0;
  directory[entry + 3] = 0;
  directory.writeUInt16LE(1, entry + 4);
  directory.writeUInt16LE(32, entry + 6);
  directory.writeUInt32LE(data.length, entry + 8);
  directory.writeUInt32LE(offset, entry + 12);
  offset += data.length;
}
await fs.writeFile(destination, Buffer.concat([directory, ...frames.map(frame => frame.data)]));
console.log(`Windows 图标已转换为 BMP/DIB 帧：${destination}`);
export default destination;
