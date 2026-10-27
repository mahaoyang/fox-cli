import path from 'node:path';

export function sendJson(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}
export async function body(req) {
  let raw = ''; for await (const part of req) { raw += part; if (raw.length > 1_000_000) throw new Error('request too large'); }
  return raw ? JSON.parse(raw) : {};
}
export function mime(file) { return ({ '.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml' })[path.extname(file)] || 'application/octet-stream'; }
