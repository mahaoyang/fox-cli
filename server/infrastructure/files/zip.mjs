import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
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

const ZIP32_MAX = 0xffffffff;
const MAX_ZIP_DIRECTORY_BYTES = 32 * 1024 * 1024;

function zipName(value) {
  const name = String(value || '').replace(/\\/g, '/').replace(/^\/+/, '');
  return name && !name.split('/').includes('..') ? Buffer.from(name, 'utf8') : null;
}

function localHeader({ name, flags, method, crc = 0, size = 0, rawSize = 0 }) {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(flags, 6);
  header.writeUInt16LE(method, 8);
  header.writeUInt32LE(crc, 14);
  header.writeUInt32LE(size, 18);
  header.writeUInt32LE(rawSize, 22);
  header.writeUInt16LE(name.length, 26);
  return header;
}

function centralHeader({ name, flags, method, crc, size, rawSize, offset }) {
  const header = Buffer.alloc(46);
  header.writeUInt32LE(0x02014b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(20, 6);
  header.writeUInt16LE(flags, 8);
  header.writeUInt16LE(method, 10);
  header.writeUInt32LE(crc, 16);
  header.writeUInt32LE(size, 20);
  header.writeUInt32LE(rawSize, 24);
  header.writeUInt16LE(name.length, 28);
  header.writeUInt32LE(offset, 42);
  return header;
}

function zipEnd(count, size, offset) {
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return end;
}

export function createZip(entries) {
  const local = [];
  const central = [];
  let offset = 0;
  let centralSize = 0;
  for (const entry of entries) {
    const name = zipName(entry.name);
    if (!name) continue;
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || '');
    const deflated = zlib.deflateRawSync(raw);
    const method = deflated.length < raw.length ? 8 : 0;
    const data = method ? deflated : raw;
    const fields = { name, flags: 0x0800, method, crc: crc32(raw), size: data.length, rawSize: raw.length, offset };
    local.push(localHeader(fields), name, data);
    central.push(centralHeader(fields), name);
    centralSize += 46 + name.length;
    offset += 30 + name.length + data.length;
  }
  return Buffer.concat([...local, ...central, zipEnd(central.length / 2, centralSize, offset)]);
}

// Storing media without recompression keeps the size known before sending headers.
// A data descriptor records the checksum after each file has streamed out.
export async function prepareStoredZip(entries) {
  const files = [];
  let offset = 0;
  let centralSize = 0;
  for (const entry of entries) {
    const name = zipName(entry.name);
    if (!name || name.length > 0xffff) throw new Error('ZIP 文件名无效');
    const stat = entry.filePath ? await fs.promises.stat(entry.filePath) : null;
    if (stat && !stat.isFile()) throw new Error('ZIP 条目不是普通文件');
    const size = stat ? stat.size : entry.data.length;
    files.push({ ...entry, name, flags: 0x0808, method: 0, size, rawSize: size, offset });
    offset += 30 + name.length + size + 16;
    centralSize += 46 + name.length;
  }
  const length = offset + centralSize + 22;
  if (length >= ZIP32_MAX || files.length >= 0xffff || centralSize > MAX_ZIP_DIRECTORY_BYTES) {
    throw Object.assign(new Error('频道备份超过 ZIP 格式上限，请分批导出'), { status: 413 });
  }

  async function* stream() {
    const directory = [];
    for (const entry of files) {
      yield localHeader({ ...entry, size: 0, rawSize: 0 });
      yield entry.name;
      const source = entry.filePath && entry.size
        ? fs.createReadStream(entry.filePath, { end: entry.size - 1 })
        : [entry.data || Buffer.alloc(0)];
      let crc = 0xffffffff;
      let received = 0;
      for await (const chunk of source) {
        crc = updateCrc32(crc, chunk);
        received += chunk.length;
        yield chunk;
      }
      if (received !== entry.size) throw new Error('素材在导出期间发生变化');
      crc = (crc ^ 0xffffffff) >>> 0;
      const descriptor = Buffer.alloc(16);
      descriptor.writeUInt32LE(0x08074b50, 0);
      descriptor.writeUInt32LE(crc, 4);
      descriptor.writeUInt32LE(entry.size, 8);
      descriptor.writeUInt32LE(entry.size, 12);
      yield descriptor;
      directory.push(centralHeader({ ...entry, crc }), entry.name);
    }
    yield* directory;
    yield zipEnd(files.length, centralSize, offset);
  }
  return { length, stream };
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
    if (tail.readUInt16LE(eocdInTail + 4) || tail.readUInt16LE(eocdInTail + 6)
        || tail.readUInt16LE(eocdInTail + 8) !== totalEntries) throw new Error('不支持分卷 ZIP');
    if (totalEntries === 0xffff || centralStart === 0xffffffff || centralSize === 0xffffffff) {
      throw new Error('不支持 ZIP64 备份');
    }
    if (centralSize > MAX_ZIP_DIRECTORY_BYTES) throw new Error('ZIP 目录过大');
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

    async function readEntry(entry, maxBytes) {
      if (entry.compressedSize > maxBytes || entry.uncompressedSize > maxBytes) {
        throw new Error(`ZIP 条目过大: ${entry.name}`);
      }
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
      if (entry.method !== 0 && entry.method !== 8) {
        throw new Error(`不支持的 ZIP 压缩算法: ${entry.method}`);
      }
      if (entry.compressedSize === 0 && entry.method !== 0
          || entry.method === 0 && entry.compressedSize !== entry.uncompressedSize) {
        throw new Error('ZIP 文件数据损坏');
      }
      const tempPath = `${targetPath}.${randomUUID()}.tmp`;
      let crc = 0xffffffff;
      let written = 0;
      const verifier = new Transform({
        transform(chunk, _enc, cb) {
          written += chunk.length;
          if (written > entry.uncompressedSize) return cb(new Error('ZIP 文件校验失败'));
          crc = updateCrc32(crc, chunk);
          cb(null, chunk);
        },
      });
      try {
        if (entry.compressedSize === 0) {
          await fs.promises.writeFile(tempPath, '', { flag: 'wx', mode: 0o600 });
        } else {
          const readStream = fs.createReadStream(filePath, {
            start: dataStart,
            end: dataStart + entry.compressedSize - 1,
          });
          const writeStream = fs.createWriteStream(tempPath, { flags: 'wx', mode: 0o600 });
          if (entry.method === 8) {
            await pipeline(readStream, zlib.createInflateRaw(), verifier, writeStream);
          } else {
            await pipeline(readStream, verifier, writeStream);
          }
        }
        if (written !== entry.uncompressedSize || ((crc ^ 0xffffffff) >>> 0) !== entry.expectedCrc) {
          throw new Error('ZIP 文件校验失败');
        }
        await fs.promises.rename(tempPath, targetPath);
      } finally {
        await fs.promises.unlink(tempPath).catch(() => {});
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
