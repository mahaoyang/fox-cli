import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

const source = path.resolve('build/icons/1024x1024.png');
const destination = path.resolve('build/fox-win.ico');
const runtimeIcon = path.resolve('.desktop/backend/public/fox.png');
const sizes = [16, 20, 24, 30, 32, 40, 48, 64, 96, 128, 256];
const png = await fs.readFile(source);
if (png.toString('ascii', 1, 4) !== 'PNG' || png.readUInt32BE(16) < 256 || png.readUInt32BE(20) < 256) {
  throw new Error('Windows 图标源文件必须是至少 256x256 的 PNG');
}

const frames = [];
for (const size of sizes) {
  const decoded = spawnSync('ffmpeg', [
    '-v', 'error', '-i', source, '-vf', `scale=${size}:${size}:flags=lanczos`,
    '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'bgra', 'pipe:1'
  ], { encoding: null, maxBuffer: 4 * 1024 * 1024 });
  if (decoded.error) throw new Error(`无法运行 ffmpeg 缩放 Windows 图标：${decoded.error.message}`);
  if (decoded.status !== 0) throw new Error(`无法生成 ${size}x${size} Windows 图标：${decoded.stderr.toString()}`);
  const pixels = decoded.stdout;
  if (pixels.length !== size * size * 4) throw new Error(`${size}x${size} Windows 图标尺寸不匹配`);

  const radius = size * 0.22;
  const maskStride = Math.ceil(size / 32) * 4;
  const mask = Buffer.alloc(maskStride * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = Math.max(radius - x - 1, x - (size - radius), 0);
      const dy = Math.max(radius - y - 1, y - (size - radius), 0);
      const i = (y * size + x) * 4;
      if (dx && dy) {
        let covered = 0;
        // Sample edge coverage so the smallest ICO frames also have smooth corners.
        for (let sy = 0.125; sy < 1; sy += 0.25) {
          for (let sx = 0.125; sx < 1; sx += 0.25) {
            const edgeX = Math.max(radius - x - sx, x + sx - (size - radius), 0);
            const edgeY = Math.max(radius - y - sy, y + sy - (size - radius), 0);
            if (edgeX ** 2 + edgeY ** 2 <= radius ** 2) covered++;
          }
        }
        pixels[i + 3] = Math.round(pixels[i + 3] * covered / 16);
      }
      if (pixels[i + 3] === 0) {
        pixels.fill(0, i, i + 4);
        mask[(size - 1 - y) * maskStride + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  if (size === 256) {
    const encoded = spawnSync('ffmpeg', [
      '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'bgra', '-s', '256x256', '-i', 'pipe:0',
      '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1',
    ], { input: pixels, maxBuffer: 4 * 1024 * 1024 });
    if (encoded.error) throw encoded.error;
    if (encoded.status !== 0) throw new Error(`无法生成应用窗口图标：${encoded.stderr.toString()}`);
    await fs.writeFile(runtimeIcon, encoded.stdout);
  }

  const dibPixels = Buffer.allocUnsafe(pixels.length);
  const rowBytes = size * 4;
  for (let y = 0; y < size; y++) {
    pixels.copy(dibPixels, (size - 1 - y) * rowBytes, y * rowBytes, (y + 1) * rowBytes);
  }

  // Classic BMP-backed ICO frames render reliably in Windows Explorer and
  // let the shell choose a close native size instead of stretching one frame.
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(dibPixels.length, 20);
  frames.push({ size, data: Buffer.concat([header, dibPixels, mask]) });
}

const directorySize = 6 + frames.length * 16;
let offset = directorySize;
const directory = Buffer.alloc(directorySize);
directory.writeUInt16LE(0, 0);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(frames.length, 4);
for (let i = 0; i < frames.length; i++) {
  const { size, data } = frames[i];
  const entry = 6 + i * 16;
  directory[entry] = size === 256 ? 0 : size;
  directory[entry + 1] = size === 256 ? 0 : size;
  directory[entry + 2] = 0;
  directory[entry + 3] = 0;
  directory.writeUInt16LE(1, entry + 4);
  directory.writeUInt16LE(32, entry + 6);
  directory.writeUInt32LE(data.length, entry + 8);
  directory.writeUInt32LE(offset, entry + 12);
  offset += data.length;
}
await fs.writeFile(destination, Buffer.concat([directory, ...frames.map(frame => frame.data)]));
console.log(`Windows 图标已生成 ${sizes.map(size => `${size}x${size}`).join(', ')} 多尺寸帧：${destination}`);
export default destination;
