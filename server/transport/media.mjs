import fs from 'node:fs/promises';
import { sendJson } from './http.mjs';

// The session action resolves and validates the reference before streaming.
export async function sendMedia(req, res, result) {
  const data = result.value;
  if (result.status !== 200) return sendJson(res, result.status, data);
  if (!['audio', 'video'].includes(data.kind)) return sendJson(res, 415, { error: '此文件不支持媒体预览' });
  const handle = await fs.open(data.path, 'r');
  let streaming = false;
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return sendJson(res, 415, { error: '请选择普通媒体文件' });
    const size = stat.size, range = req.headers.range;
    let start = 0, end = size - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match && (match[1] || match[2])) {
        start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
        end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      } else start = NaN;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= size) {
        res.writeHead(416, { 'content-range': `bytes */${size}` }); res.end(); return;
      }
    }
    res.writeHead(range ? 206 : 200, {
      'content-type': data.mime, 'content-length': Math.max(0, end - start + 1),
      'accept-ranges': 'bytes', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
      ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
    });
    if (!size) { res.end(); return; }
    const stream = handle.createReadStream({ start, end });
    streaming = true;
    res.on('close', () => stream.destroy());
    stream.on('error', error => res.destroy(error));
    stream.pipe(res);
  } finally { if (!streaming) await handle.close(); }
}
