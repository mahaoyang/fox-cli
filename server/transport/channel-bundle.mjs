import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { sendJson, body } from './http.mjs';

const MAX_BUNDLE_IMPORT_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB
const PENDING_IMPORT_TTL_MS = 15 * 60 * 1000;
const MAX_PENDING_IMPORTS = 4;
const TEMP_IMPORT_FILE_RE = /^fox-channel-import-[0-9a-f-]+\.zip$/i;

async function sweepStaleImportTempFiles() {
  const tmpRoot = os.tmpdir();
  const cutoff = Date.now() - PENDING_IMPORT_TTL_MS;
  const entries = await fs.promises.readdir(tmpRoot).catch(() => []);
  await Promise.all(entries.map(async name => {
    if (!TEMP_IMPORT_FILE_RE.test(name)) return;
    const fullPath = path.join(tmpRoot, name);
    const stat = await fs.promises.stat(fullPath).catch(() => null);
    if (stat?.isFile() && stat.mtimeMs < cutoff) {
      await fs.promises.unlink(fullPath).catch(() => {});
    }
  }));
}

// Backup download and the two-step import: a dry run keeps the upload until the user confirms.
export function createChannelBundleRoutes({ channelBridge }) {
  const pendingImports = new Map();
  void sweepStaleImportTempFiles();

  function removePendingImport(uploadId) {
    const item = pendingImports.get(uploadId);
    if (!item) return null;
    clearTimeout(item.timer);
    pendingImports.delete(uploadId);
    return item.filePath;
  }

  async function saveRequestToTempFile(req) {
    const tmpPath = path.join(os.tmpdir(), `fox-channel-import-${randomUUID()}.zip`);
    const ws = fs.createWriteStream(tmpPath, { flags: 'wx', mode: 0o600 });
    let total = 0;
    const limit = new Transform({
      transform(chunk, encoding, done) {
        total += chunk.length;
        if (total > MAX_BUNDLE_IMPORT_BYTES) {
          return done(Object.assign(new Error('备份文件过大（最大 10 GB）'), { status: 413 }));
        }
        done(null, chunk);
      },
    });
    // Keep the request socket available for the error response.
    const abort = error => limit.destroy(error || new Error('上传中断'));
    req.once('error', abort);
    req.once('aborted', abort);
    try {
      await pipeline(req.pipe(limit), ws);
      return tmpPath;
    } catch (err) {
      req.unpipe(limit);
      req.resume();
      await fs.promises.unlink(tmpPath).catch(() => {});
      throw err;
    } finally {
      req.off('error', abort);
      req.off('aborted', abort);
    }
  }

  return async ({ req, res, url }) => {
    if (['GET', 'HEAD'].includes(req.method) && url.pathname === '/api/channels/bundle/export') {
      const rawIds = url.searchParams.get('channelIds');
      const channelIds = rawIds !== null ? rawIds.split(',').map(s => s.trim()).filter(Boolean) : undefined;
      const zip = await channelBridge.exportChannelBundle({ channelIds });
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': 'attachment',
        'Content-Length': String(zip.length),
        'Cache-Control': 'no-store',
      });
      if (req.method === 'HEAD') res.end();
      else await pipeline(zip.stream(), res);

      return true;
    }

    if (req.method === 'DELETE' && url.pathname === '/api/channels/bundle/import') {
      const filePath = removePendingImport(url.searchParams.get('uploadId'));
      if (filePath) await fs.promises.unlink(filePath).catch(() => {});
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && url.pathname === '/api/channels/bundle/import') {
      const dryRun = url.searchParams.get('dryRun') === '1';
      const uploadId = url.searchParams.get('uploadId') || '';
      let decisions = {};
      const rawDecisions = req.headers['x-channel-decisions'];
      if (!dryRun && uploadId && req.headers['content-type']?.split(';')[0] === 'application/json') {
        try { decisions = await body(req); }
        catch { return sendJson(res, 400, { error: '冲突决策参数无效' }); }
      } else if (typeof rawDecisions === 'string' && rawDecisions.trim()) {
        try {
          decisions = JSON.parse(decodeURIComponent(rawDecisions));
        } catch {
          return sendJson(res, 400, { error: '冲突决策参数无效' });
        }
      }

      let filePath;
      if (!dryRun && uploadId) {
        filePath = removePendingImport(uploadId) || '';
        if (!filePath) {
          return sendJson(res, 400, { error: '导入会话已过期，请重新选择备份文件' });
        }
      } else {
        try {
          filePath = await saveRequestToTempFile(req);
        } catch (err) {
          return sendJson(res, err.status || 400, { error: err.message || '接收备份文件失败' });
        }
      }

      if (dryRun) {
        try {
          const result = await channelBridge.importChannelBundle({ filePath, dryRun: true, decisions });
          while (pendingImports.size >= MAX_PENDING_IMPORTS) {
            const oldestId = pendingImports.keys().next().value;
            const evictedPath = removePendingImport(oldestId);
            if (evictedPath) await fs.promises.unlink(evictedPath).catch(() => {});
          }
          const nextUploadId = randomUUID();
          const timer = setTimeout(() => {
            const expiredPath = removePendingImport(nextUploadId);
            if (expiredPath) fs.promises.unlink(expiredPath).catch(() => {});
          }, PENDING_IMPORT_TTL_MS);
          timer.unref?.();
          pendingImports.set(nextUploadId, { filePath, timer });
          return sendJson(res, 200, { ...result, uploadId: nextUploadId });
        } catch (err) {
          await fs.promises.unlink(filePath).catch(() => {});
          throw err;
        }
      }

      try {
        return sendJson(res, 200, await channelBridge.importChannelBundle({ filePath, dryRun: false, decisions }));
      } finally {
        await fs.promises.unlink(filePath).catch(() => {});
      }
    }
  };
}
