import { createReadStream } from 'node:fs';
import { sendJson } from './http.mjs';

export function streamAsset(req, res, { filePath, size, mime }, maxAge) {
  const headers = {
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'Cache-Control': `private, max-age=${maxAge}`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  };
  let range;
  const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (match && (match[1] || match[2])) {
    const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    if (start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    range = { start, end };
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = String(range ? range.end - range.start + 1 : size);
  const stream = createReadStream(filePath, range);
  res.once('close', () => stream.destroy());
  // Resolve only after the response has started: the router treats an unsent response as unhandled.
  return new Promise(resolve => {
    res.once('close', resolve);
    stream.once('error', () => {
      if (res.headersSent) res.destroy();
      else sendJson(res, 404, { error: '无法读取素材文件' });
      resolve();
    });
    stream.once('open', () => {
      if (res.destroyed) { stream.destroy(); resolve(); return; }
      res.writeHead(range ? 206 : 200, headers);
      stream.pipe(res);
      resolve();
    });
  });
}
