import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { finished, pipeline } from 'node:stream/promises';
import { once } from 'node:events';
import { sendJson, body } from './http.mjs';
import { streamAsset } from './asset-stream.mjs';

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

export function createChannelsRoutes({ channelBridge }) {
  const pendingImports = new Map();
  const commentWrites = new Map();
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
    const completion = finished(ws, { cleanup: true });
    completion.catch(() => {});
    let total = 0;
    try {
      for await (const chunk of req) {
        total += chunk.length;
        if (total > MAX_BUNDLE_IMPORT_BYTES) {
          throw Object.assign(new Error('备份文件过大（最大 10 GB）'), { status: 413 });
        }
        if (!ws.write(chunk)) await once(ws, 'drain');
      }
      ws.end();
      await completion;
      return tmpPath;
    } catch (err) {
      ws.destroy();
      await completion.catch(() => {});
      await fs.promises.unlink(tmpPath).catch(() => {});
      throw err;
    }
  }

  return async ({ req, res, url }) => {
    if (!channelBridge || !url.pathname.startsWith('/api/channels')) return;

    if (req.method === 'GET' && url.pathname === '/api/channels/status') {
      return sendJson(res, 200, await channelBridge.getStatus());
    }

    if (req.method === 'PUT' && url.pathname === '/api/channels/credentials') {
      const payload = await body(req);
      return sendJson(res, 200, await channelBridge.saveCredentials(payload || {}));
    }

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

      let filePath = '';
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

    if (req.method === 'GET' && url.pathname === '/api/channels/keys/export') {
      return sendJson(res, 200, await channelBridge.exportYoutubeCredentials());
    }

    if (req.method === 'POST' && url.pathname === '/api/channels/keys') {
      const payload = await body(req);
      return sendJson(res, 200, await channelBridge.savePlatformKey(payload || {}));
    }

    const keyMatch = url.pathname.match(/^\/api\/channels\/keys\/([^/]+)(?:\/(activate|reveal))?$/);
    if (keyMatch) {
      const keyId = decodeURIComponent(keyMatch[1]);
      const sub = keyMatch[2];
      if (!sub && req.method === 'DELETE') {
        return sendJson(res, 200, await channelBridge.deletePlatformKey(keyId));
      }
      if (sub === 'activate' && req.method === 'POST') {
        return sendJson(res, 200, await channelBridge.activatePlatformKey(keyId));
      }
      if (sub === 'reveal' && req.method === 'GET') {
        return sendJson(res, 200, await channelBridge.revealPlatformKey(keyId));
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/channels') {
      const payload = await body(req);
      return sendJson(res, 200, await channelBridge.addChannel(payload || {}));
    }

    if (url.pathname === '/api/channels/assets/open-dir' && req.method === 'POST') {
      const payload = await body(req);
      return sendJson(res, 200, await channelBridge.openAssetsDir(payload?.relPath ?? ''));
    }

    if (url.pathname === '/api/channels/assets/tree' && req.method === 'GET') {
      return sendJson(res, 200, await channelBridge.listAssetTree({
        scope: url.searchParams.get('scope') || '',
        channel: url.searchParams.get('channel') || '',
      }));
    }

    if (url.pathname === '/api/channels/assets/tree-file' && req.method === 'GET') {
      const relPath = url.searchParams.get('path') || '';
      return streamAsset(req, res, await channelBridge.getAssetTreeFile(relPath), 60);
    }

    const avatar = url.pathname.match(/^\/api\/channels\/([A-Za-z0-9_-]+)\/avatar$/);
    if (avatar && req.method === 'GET') {
      const { data, mime } = await channelBridge.getAvatar(avatar[1]);
      res.writeHead(200, {
        'Content-Type': mime,
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': data.length,
      });
      return res.end(data);
    }

    if (url.pathname === '/api/channels/assets/audit' && req.method === 'GET') {
      return sendJson(res, 200, await channelBridge.auditAssets());
    }
    if (url.pathname === '/api/channels/assets/cleanup' && ['GET', 'POST'].includes(req.method)) {
      const confirmation = req.method === 'POST' ? (await body(req))?.confirmation : '';
      if (req.method === 'POST' && !confirmation) throw Object.assign(new Error('请先预览清理内容'), { status: 400 });
      return sendJson(res, 200, await channelBridge.collectAssets(confirmation));
    }
    const maintenance = url.pathname.match(/^\/api\/channels\/([^/]+)\/(purge|transfer-assets|verify|sync-name)$/);
    if (maintenance && ['GET', 'POST'].includes(req.method)) {
      const id = decodeURIComponent(maintenance[1]);
      if (maintenance[2] === 'verify' && req.method === 'POST') return sendJson(res, 200, await channelBridge.verifyChannel(id));
      if (maintenance[2] === 'sync-name' && req.method === 'POST') {
        return sendJson(res, 200, await channelBridge.verifyChannel(id, { syncName: true }));
      }
      if (maintenance[2] === 'purge') {
        const confirmation = req.method === 'POST' ? (await body(req))?.confirmation : '';
        if (req.method === 'POST' && !confirmation) throw Object.assign(new Error('请先预览清理内容'), { status: 400 });
        return sendJson(res, 200, await channelBridge.purgeChannel(id, confirmation));
      }
      if (maintenance[2] === 'transfer-assets' && req.method === 'POST') return sendJson(res, 200, await channelBridge.transferAssets(id, await body(req)));
    }

    if (url.pathname === '/api/channels/assets/upload' && req.method === 'POST') {
      const chunks = [];
      let total = 0;
      const MAX_BYTES = 200 * 1024 * 1024;
      for await (const chunk of req) {
        total += chunk.length;
        if (total > MAX_BYTES) {
          throw Object.assign(new Error('单个素材文件不能超过 200MB'), { status: 413 });
        }
        chunks.push(chunk);
      }
      const decodeHeader = (key) => {
        const v = req.headers[key];
        if (!v) return '';
        try { return decodeURIComponent(String(v)); } catch { return String(v); }
      };
      return sendJson(res, 200, await channelBridge.importUploadedAsset({
        fileName: decodeHeader('x-file-name') || 'asset.bin',
        buffer: Buffer.concat(chunks),
        category: decodeHeader('x-category') || 'auto',
        scope: decodeHeader('x-scope') || 'shared',
        channel: decodeHeader('x-channel') || '',
        roleKey: decodeHeader('x-role-key') || '',
        notes: decodeHeader('x-notes') || '',
      }));
    }

    if (url.pathname === '/api/channels/assets') {
      if (req.method === 'GET') {
        return sendJson(res, 200, await channelBridge.listAssets({
          channel: url.searchParams.get('channel') || '',
          category: url.searchParams.get('category') || '',
          scope: url.searchParams.get('scope') || '',
          tag: url.searchParams.get('tag') || '',
          noShared: url.searchParams.get('noShared') === '1',
          resolveOverrides: url.searchParams.get('resolveOverrides') === '1',
        }));
      }
      if (req.method === 'POST') {
        const payload = await body(req);
        return sendJson(res, 200, await channelBridge.addAsset(payload || {}));
      }
    }

    const assetFileMatch = url.pathname.match(/^\/api\/channels\/assets\/([^/]+)\/file$/);
    if (assetFileMatch && req.method === 'GET') {
      const assetId = decodeURIComponent(assetFileMatch[1]);
      return streamAsset(req, res, await channelBridge.getAssetFile(assetId), 300);
    }

    const assetItemMatch = url.pathname.match(/^\/api\/channels\/assets\/([^/]+)$/);
    if (assetItemMatch) {
      const assetId = decodeURIComponent(assetItemMatch[1]);
      if (req.method === 'PATCH') {
        const payload = await body(req);
        return sendJson(res, 200, await channelBridge.updateAsset(assetId, payload || {}));
      }
      if (req.method === 'DELETE') {
        const deleteFile = url.searchParams.get('deleteFile') !== '0';
        return sendJson(res, 200, await channelBridge.deleteAsset(assetId, { deleteFile }));
      }
    }

    const plItemMatch = url.pathname.match(/^\/api\/channels\/([^/]+)\/playlists\/([^/]+)$/);
    if (plItemMatch && req.method === 'DELETE') {
      const channelId = decodeURIComponent(plItemMatch[1]);
      const playlistId = decodeURIComponent(plItemMatch[2]);
      return sendJson(res, 200, await channelBridge.deletePlaylist(channelId, playlistId));
    }

    const commentRoute = url.pathname.match(/^\/api\/channels\/([^/]+)\/(videos|comments)\/([^/]+)\/(comments|replies)$/);
    if (commentRoute) {
      const [, channel, resource, target, action] = commentRoute;
      const replies = resource === 'comments' && action === 'replies';
      const video = resource === 'videos' && action === 'comments';
      const channelId = decodeURIComponent(channel);
      const targetId = decodeURIComponent(target);
      const writeKey = JSON.stringify([channelId, targetId]);
      if ((replies || video) && req.method === 'GET') {
        const pageToken = url.searchParams.get('pageToken') || '';
        const previous = replies && commentWrites.get(writeKey);
        const page = await channelBridge.listVideoComments(channelId, targetId, { replies, pageToken });
        if (previous?.uncertain && !pageToken && commentWrites.get(writeKey) === previous) {
          commentWrites.delete(writeKey);
        }
        return sendJson(res, 200, page);
      }
      if (replies && req.method === 'POST') {
        const payload = await body(req);
        const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
        if (!text || Array.from(text).length > 10000 || text.includes('\0')) {
          return sendJson(res, 400, { error: '请输入 1–10000 字的回复' });
        }
        const previous = commentWrites.get(writeKey);
        if (previous) {
          const { uncertain } = previous;
          return sendJson(res, 409, {
            code: uncertain ? 'REPLY_UNCONFIRMED' : 'REPLY_PENDING',
            error: uncertain ? '回复发送结果待核实，请先查看该评论的回复' : '这条评论已有回复正在发送',
          });
        }
        const write = { uncertain: false };
        commentWrites.set(writeKey, write);
        try {
          return sendJson(res, 200, await channelBridge.replyToVideoComment(channelId, targetId, text));
        } catch (error) {
          write.uncertain = error.code === 'REPLY_UNCONFIRMED';
          throw error;
        } finally {
          if (!write.uncertain) commentWrites.delete(writeKey);
        }
      }
    }

    const channelMatch = url.pathname.match(/^\/api\/channels\/([^/]+)$/);
    if (channelMatch && req.method === 'PATCH') {
      const payload = await body(req);
      return sendJson(res, 200, await channelBridge.renameChannel(decodeURIComponent(channelMatch[1]), payload?.name));
    }
    if (channelMatch && req.method === 'DELETE') {
      const channelId = decodeURIComponent(channelMatch[1]);
      return sendJson(res, 200, await channelBridge.deleteChannel(channelId));
    }

    const match = url.pathname.match(/^\/api\/channels\/([^/]+)\/(sync|episodes|auth|proxy|playlists)$/);
    if (!match) return;
    const channelId = decodeURIComponent(match[1]);
    const action = match[2];

    if (action === 'playlists' && req.method === 'GET') {
      const refresh = url.searchParams.get('refresh') === '1';
      return sendJson(res, 200, await channelBridge.listPlaylists(channelId, { refresh }));
    }

    if (action === 'playlists' && req.method === 'POST') {
      const payload = await body(req);
      return sendJson(res, 200, await channelBridge.createPlaylist(channelId, payload || {}));
    }

    if (action === 'proxy' && req.method === 'PUT') {
      const payload = await body(req);
      return sendJson(res, 200, await channelBridge.saveChannelProxy(channelId, payload || {}));
    }

    if (action === 'voice' && req.method === 'PUT') {
      const payload = await body(req);
      return sendJson(res, 200, await channelBridge.saveChannelVoice(channelId, payload || {}));
    }

    if (action === 'sync' && req.method === 'POST') {
      const payload = await body(req);
      return sendJson(res, 200, await channelBridge.syncChannel(channelId, payload || {}));
    }

    if (action === 'episodes' && req.method === 'GET') {
      const limit = Number(url.searchParams.get('limit')) || 30;
      return sendJson(res, 200, await channelBridge.listEpisodes(channelId, { limit, offset: Number(url.searchParams.get('offset')) }));
    }

    if (action === 'auth' && req.method === 'POST') {
      return sendJson(res, 200, await channelBridge.startAuth(channelId));
    }

    if (action === 'auth' && req.method === 'GET') {
      return sendJson(res, 200, await channelBridge.getAuthStatus(channelId));
    }

    if (action === 'auth' && req.method === 'DELETE') {
      return sendJson(res, 200, channelBridge.cancelAuth(channelId));
    }
  };
}
