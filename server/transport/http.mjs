import path from 'node:path';

export function sendJson(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}
export async function readRawBody(req, limit = 1_000_000) {
  // Collect bytes and decode once: decoding per chunk corrupts multibyte characters that straddle a chunk boundary.
  const parts = []; let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > limit) throw Object.assign(new Error('请求体过大'), { status: 413, code: 'payload_too_large' });
    parts.push(part);
  }
  return Buffer.concat(parts);
}
export async function body(req, limit) {
  const raw = (await readRawBody(req, limit)).toString('utf8');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('请求 JSON 格式无效'), { status: 400, code: 'invalid_json' });
  }
}
export function mime(file) { return ({ '.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml' })[path.extname(file)] || 'application/octet-stream'; }
