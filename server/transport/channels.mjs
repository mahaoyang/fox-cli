import { createReadStream } from 'node:fs';
import { sendJson, body } from './http.mjs';

export function createChannelsRoutes({ channelBridge }) {
  return async ({ req, res, url }) => {
    if (!channelBridge || !url.pathname.startsWith('/api/channels')) return;

    if (req.method === 'GET' && url.pathname === '/api/channels/status') {
      return sendJson(res, 200, await channelBridge.getStatus());
    }

    if (req.method === 'PUT' && url.pathname === '/api/channels/credentials') {
      const payload = await body(req);
      return sendJson(res, 200, await channelBridge.saveCredentials(payload || {}));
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

    if (url.pathname === '/api/channels/connect') {
      if (req.method === 'POST') {
        return sendJson(res, 200, await channelBridge.startConnectChannel());
      }
      if (req.method === 'GET') {
        return sendJson(res, 200, channelBridge.getConnectStatus());
      }
      if (req.method === 'DELETE') {
        return sendJson(res, 200, channelBridge.cancelConnect());
      }
    }

    if (url.pathname === '/api/channels/assets/open-dir' && req.method === 'POST') {
      const payload = await body(req).catch(() => ({}));
      return sendJson(res, 200, await channelBridge.openAssetsDir(payload?.relPath || ''));
    }

    if (url.pathname === '/api/channels/assets/tree' && req.method === 'GET') {
      return sendJson(res, 200, await channelBridge.listAssetTree({
        scope: url.searchParams.get('scope') || '',
        channel: url.searchParams.get('channel') || '',
      }));
    }

    if (url.pathname === '/api/channels/assets/tree-file' && req.method === 'GET') {
      const relPath = url.searchParams.get('path') || '';
      const { filePath, size, mime } = await channelBridge.getAssetTreeFile(relPath);
      const range = req.headers.range;
      if (range && typeof range === 'string') {
        const m = range.match(/bytes=(\d*)-(\d*)/);
        if (m) {
          const start = m[1] ? Number.parseInt(m[1], 10) : 0;
          const end = m[2] ? Math.min(Number.parseInt(m[2], 10), size - 1) : size - 1;
          if (!Number.isNaN(start) && !Number.isNaN(end) && start <= end && start < size) {
            res.writeHead(206, {
              'Content-Type': mime,
              'Content-Range': `bytes ${start}-${end}/${size}`,
              'Accept-Ranges': 'bytes',
              'Content-Length': String(end - start + 1),
              'Cache-Control': 'private, max-age=60',
            });
            createReadStream(filePath, { start, end }).pipe(res);
            return;
          }
        }
      }
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': String(size),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=60',
      });
      createReadStream(filePath).pipe(res);
      return;
    }

    if (url.pathname === '/api/channels/assets/audit' && req.method === 'GET') {
      return sendJson(res, 200, await channelBridge.auditAssets());
    }
    if (url.pathname === '/api/channels/assets/cleanup' && ['GET', 'POST'].includes(req.method)) {
      const confirmation = req.method === 'POST' ? (await body(req))?.confirmation : '';
      if (req.method === 'POST' && !confirmation) throw Object.assign(new Error('请先预览清理内容'), { status: 400 });
      return sendJson(res, 200, await channelBridge.collectAssets(confirmation));
    }
    const maintenance = url.pathname.match(/^\/api\/channels\/([^/]+)\/(purge|transfer-assets|verify)$/);
    if (maintenance && ['GET', 'POST'].includes(req.method)) {
      const id = decodeURIComponent(maintenance[1]);
      if (maintenance[2] === 'verify' && req.method === 'POST') return sendJson(res, 200, await channelBridge.verifyChannel(id));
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
      const { filePath, size, mime } = await channelBridge.getAssetFile(assetId);
      const range = req.headers.range;
      if (range && typeof range === 'string') {
        const m = range.match(/bytes=(\d*)-(\d*)/);
        if (m) {
          const start = m[1] ? Number.parseInt(m[1], 10) : 0;
          const end = m[2] ? Math.min(Number.parseInt(m[2], 10), size - 1) : size - 1;
          if (!Number.isNaN(start) && !Number.isNaN(end) && start <= end && start < size) {
            res.writeHead(206, {
              'Content-Type': mime,
              'Content-Range': `bytes ${start}-${end}/${size}`,
              'Accept-Ranges': 'bytes',
              'Content-Length': String(end - start + 1),
              'Cache-Control': 'private, max-age=300',
            });
            createReadStream(filePath, { start, end }).pipe(res);
            return;
          }
        }
      }
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': String(size),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=300',
      });
      createReadStream(filePath).pipe(res);
      return;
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

    const delMatch = url.pathname.match(/^\/api\/channels\/([^/]+)$/);
    if (delMatch && req.method === 'DELETE') {
      const channelId = decodeURIComponent(delMatch[1]);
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

    if (action === 'sync' && req.method === 'POST') {
      const payload = await body(req).catch(() => ({}));
      return sendJson(res, 200, await channelBridge.syncChannel(channelId, payload || {}));
    }

    if (action === 'episodes' && req.method === 'GET') {
      const limit = Number(url.searchParams.get('limit')) || 30;
      return sendJson(res, 200, await channelBridge.listEpisodes(channelId, { limit }));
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
