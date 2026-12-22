import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { mime, sendJson } from './http.mjs';

// Open first, then stat and stream the same descriptor. Memory is bounded by
// stream backpressure, even for large assets; no unbounded content cache.
// `packed` holds the installed app's own page files, already in memory (see bootstrap/file-pack.mjs).
export function createStaticHandler(root, packed = new Map()) {
  return async (req, res, url) => {
    let base = path.join(root, 'public');
    let relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).slice(1);
    if (url.pathname.startsWith('/shared/policies/')) {
      base = path.join(root, 'shared', 'policies');
      relative = decodeURIComponent(url.pathname.slice('/shared/policies/'.length));
      if (!relative.endsWith('.js')) return sendJson(res, 403, { error: 'forbidden' });
    } else if (url.pathname.startsWith('/shared/contracts/')) {
      base = path.join(root, 'shared', 'contracts');
      relative = decodeURIComponent(url.pathname.slice('/shared/contracts/'.length));
      if (!relative.endsWith('.js')) return sendJson(res,403,{error:'forbidden'});
    } else if (url.pathname === '/theme-policy.js') {
      base = path.join(root, 'shared'); relative = 'theme-policy.cjs';
    }
    const file = path.resolve(base, relative);
    if (!file.startsWith(base + path.sep)) return sendJson(res, 403, { error: 'forbidden' });
    const ready = packed.get(file);
    if (ready) {
      const headers = { 'content-type': mime(file), 'cache-control': 'no-cache', etag: ready.etag };
      if (req.headers['if-none-match']?.split(/\s*,\s*/).includes(ready.etag)) { res.writeHead(304, headers); return res.end(); }
      res.writeHead(200, { ...headers, 'content-length': ready.body.length });
      return res.end(req.method === 'HEAD' ? undefined : ready.body);
    }
    let handle;
    try {
      handle = await fs.promises.open(file, 'r');
      const stat = await handle.stat();
      if (!stat.isFile()) return sendJson(res, 404, { error: 'not found' });
      const etag = `W/"${stat.size.toString(16)}-${stat.mtimeMs.toString(16)}"`;
      const headers = { 'content-type': file.endsWith('.cjs') ? 'text/javascript' : mime(file), 'cache-control': 'no-cache', etag };
      if (req.headers['if-none-match']?.split(/\s*,\s*/).includes(etag)) {
        res.writeHead(304, headers); return res.end();
      }
      res.writeHead(200, { ...headers, 'content-length': stat.size });
      if (req.method === 'HEAD') return res.end();
      await pipeline(handle.createReadStream({ autoClose: false }), res);
    } catch (error) {
      if (res.headersSent) { res.destroy(error); return; }
      if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) return sendJson(res, 404, { error: 'not found' });
      throw error;
    } finally { await handle?.close(); }
  };
}
