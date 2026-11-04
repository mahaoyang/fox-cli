import { timingSafeEqual } from 'node:crypto';

// Electron adds the per-launch secret outside the renderer, including EventSource.
export function checkAccess(req, token) {
  let origin;
  try { origin = new URL(`http://${req.headers.host || 'localhost'}`); }
  catch { return { status: 400, error: '请求地址无效' }; }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) return { status: 403, error: '仅允许本机访问' };
  if ((req.headers.origin && req.headers.origin !== origin.origin) || req.headers['sec-fetch-site'] === 'cross-site') return { status: 403, error: '请求来源无效' };
  if (token) {
    const supplied = Buffer.from(String(req.headers['x-fox-token'] || ''));
    const expected = Buffer.from(token);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return { status: 401, error: '访问凭据无效' };
  }
  return null;
}
