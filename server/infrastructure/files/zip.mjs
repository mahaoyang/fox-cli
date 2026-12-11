import fs from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function createZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const name = String(entry.name || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!name || name.split('/').includes('..')) continue;
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || '');
    const crc = crc32(raw);
    const deflated = zlib.deflateRawSync(raw);
    const useDeflate = deflated.length < raw.length;
    const method = useDeflate ? 8 : 0;
    const body = useDeflate ? deflated : raw;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(body.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, body);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(body.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + body.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(centralParts.length / 2, 8);
  eocd.writeUInt16LE(centralParts.length / 2, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

export function readZip(buffer, { maxBytes = 512 * 1024 * 1024 } = {}) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('无效的 ZIP 文件');

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let ptr = buf.readUInt32LE(eocdOffset + 16);
  const centralStart = ptr;
  const centralEnd = centralStart + buf.readUInt32LE(eocdOffset + 12);
  if (centralEnd > eocdOffset) throw new Error('ZIP 目录损坏');
  const entries = [];
  const names = new Set();
  let remaining = maxBytes;

  for (let i = 0; i < totalEntries; i++) {
    if (ptr + 46 > centralEnd || buf.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error('ZIP 目录损坏');
    }
    const method = buf.readUInt16LE(ptr + 10);
    const compressedSize = buf.readUInt32LE(ptr + 20);
    const uncompressedSize = buf.readUInt32LE(ptr + 24);
    const expectedCrc = buf.readUInt32LE(ptr + 16);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localOffset = buf.readUInt32LE(ptr + 42);
    const name = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8').replace(/\\/g, '/');
    ptr += 46 + nameLen + extraLen + commentLen;

    if (ptr > centralEnd) throw new Error('ZIP 目录损坏');
    if (!name || name.endsWith('/')) continue;
    if (names.has(name)) throw new Error(`ZIP 包含重复文件: ${name}`);
    names.add(name);
    if (name.startsWith('/') || /^[a-z]:/i.test(name) || name.includes('\0') || name.split('/').includes('..')) {
      throw new Error(`ZIP 包含非法路径: ${name}`);
    }
    if (localOffset + 30 > centralStart || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error('ZIP 文件头损坏');
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > centralStart) throw new Error('ZIP 文件数据损坏');
    if (uncompressedSize > remaining) throw new Error('ZIP 解压大小超出限制');
    const compressed = buf.subarray(dataStart, dataStart + compressedSize);
    let data;
    if (method === 0 && compressedSize === uncompressedSize) data = Buffer.from(compressed);
    else if (method === 8) data = zlib.inflateRawSync(compressed, { maxOutputLength: Math.max(1, uncompressedSize) });
    else throw new Error(`不支持的 ZIP 压缩算法: ${method}`);

    if (data.length !== uncompressedSize || crc32(data) !== expectedCrc) throw new Error('ZIP 文件校验失败');
    remaining -= data.length;
    entries.push({ name, data });
  }
  return entries;
}

function updateCrc32(crc, buf) {
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return crc;
}

export async function openZipFile(filePath) {
  const fh = await fs.promises.open(filePath, 'r');
  try {
    const stat = await fh.stat();
    const fileSize = stat.size;
    if (fileSize < 22) throw new Error('无效的 ZIP 文件');

    const tailSize = Math.min(fileSize, 65557);
    const tailOffset = fileSize - tailSize;
    const tail = Buffer.alloc(tailSize);
    await fh.read(tail, 0, tailSize, tailOffset);

    let eocdInTail = -1;
    for (let i = tailSize - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === tailSize) {
        eocdInTail = i;
        break;
      }
    }
    if (eocdInTail < 0) throw new Error('无效的 ZIP 文件');

    const eocdOffset = tailOffset + eocdInTail;
    const totalEntries = tail.readUInt16LE(eocdInTail + 10);
    const centralSize = tail.readUInt32LE(eocdInTail + 12);
    const centralStart = tail.readUInt32LE(eocdInTail + 16);
    if (centralStart + centralSize > eocdOffset) throw new Error('ZIP 目录损坏');

    const centralBuf = Buffer.alloc(centralSize);
    await fh.read(centralBuf, 0, centralSize, centralStart);

    const entries = [];
    const names = new Set();
    let ptr = 0;
    for (let i = 0; i < totalEntries; i++) {
      if (ptr + 46 > centralSize || centralBuf.readUInt32LE(ptr) !== 0x02014b50) {
        throw new Error('ZIP 目录损坏');
      }
      const method = centralBuf.readUInt16LE(ptr + 10);
      const expectedCrc = centralBuf.readUInt32LE(ptr + 16);
      const compressedSize = centralBuf.readUInt32LE(ptr + 20);
      const uncompressedSize = centralBuf.readUInt32LE(ptr + 24);
      const nameLen = centralBuf.readUInt16LE(ptr + 28);
      const extraLen = centralBuf.readUInt16LE(ptr + 30);
      const commentLen = centralBuf.readUInt16LE(ptr + 32);
      const localOffset = centralBuf.readUInt32LE(ptr + 42);
      const name = centralBuf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8').replace(/\\/g, '/');
      ptr += 46 + nameLen + extraLen + commentLen;

      if (ptr > centralSize) throw new Error('ZIP 目录损坏');
      if (!name || name.endsWith('/')) continue;
      if (names.has(name)) throw new Error(`ZIP 包含重复文件: ${name}`);
      names.add(name);
      if (name.startsWith('/') || /^[a-z]:/i.test(name) || name.includes('\0') || name.split('/').includes('..')) {
        throw new Error(`ZIP 包含非法路径: ${name}`);
      }
      if (localOffset + 30 > centralStart) throw new Error('ZIP 文件头损坏');
      entries.push({ name, method, expectedCrc, compressedSize, uncompressedSize, localOffset });
    }

    async function locateData(entry) {
      const header = Buffer.alloc(30);
      await fh.read(header, 0, 30, entry.localOffset);
      if (header.readUInt32LE(0) !== 0x04034b50) throw new Error('ZIP 文件头损坏');
      const localNameLen = header.readUInt16LE(26);
      const localExtraLen = header.readUInt16LE(28);
      const dataStart = entry.localOffset + 30 + localNameLen + localExtraLen;
      if (dataStart + entry.compressedSize > centralStart) throw new Error('ZIP 文件数据损坏');
      return dataStart;
    }

    async function readEntry(entry) {
      const dataStart = await locateData(entry);
      const compressed = Buffer.alloc(entry.compressedSize);
      if (entry.compressedSize > 0) await fh.read(compressed, 0, entry.compressedSize, dataStart);
      let data;
      if (entry.method === 0 && entry.compressedSize === entry.uncompressedSize) data = compressed;
      else if (entry.method === 8) data = zlib.inflateRawSync(compressed, { maxOutputLength: Math.max(1, entry.uncompressedSize) });
      else throw new Error(`不支持的 ZIP 压缩算法: ${entry.method}`);
      if (data.length !== entry.uncompressedSize || crc32(data) !== entry.expectedCrc) throw new Error('ZIP 文件校验失败');
      return data;
    }

    async function extractEntryToFile(entry, targetPath) {
      const dataStart = await locateData(entry);
      if (entry.compressedSize === 0 && entry.uncompressedSize === 0) {
        await fs.promises.writeFile(targetPath, Buffer.alloc(0));
        return;
      }
      if (entry.method !== 0 && entry.method !== 8) {
        throw new Error(`不支持的 ZIP 压缩算法: ${entry.method}`);
      }
      if (entry.method === 0 && entry.compressedSize !== entry.uncompressedSize) {
        throw new Error('ZIP 文件数据损坏');
      }
      const readStream = fs.createReadStream(filePath, {
        start: dataStart,
        end: dataStart + entry.compressedSize - 1,
        highWaterMark: 256 * 1024,
      });
      let crc = 0xffffffff;
      let written = 0;
      const verifier = new Transform({
        transform(chunk, _enc, cb) {
          written += chunk.length;
          crc = updateCrc32(crc, chunk);
          cb(null, chunk);
        },
      });
      const writeStream = fs.createWriteStream(targetPath);
      try {
        if (entry.method === 8) {
          await pipeline(readStream, zlib.createInflateRaw(), verifier, writeStream);
        } else {
          await pipeline(readStream, verifier, writeStream);
        }
        if (written !== entry.uncompressedSize || ((crc ^ 0xffffffff) >>> 0) !== entry.expectedCrc) {
          throw new Error('ZIP 文件校验失败');
        }
      } catch (err) {
        await fs.promises.unlink(targetPath).catch(() => {});
        throw err;
      }
    }

    return {
      entries,
      readEntry,
      extractEntryToFile,
      close: () => fh.close(),
    };
  } catch (err) {
    await fh.close().catch(() => {});
    throw err;
  }
}
