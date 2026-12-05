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

    const delMatch = url.pathname.match(/^\/api\/channels\/([^/]+)$/);
    if (delMatch && req.method === 'DELETE') {
      const channelId = decodeURIComponent(delMatch[1]);
      return sendJson(res, 200, await channelBridge.deleteChannel(channelId));
    }

    const match = url.pathname.match(/^\/api\/channels\/([^/]+)\/(sync|episodes|auth|proxy)$/);
    if (!match) return;
    const channelId = decodeURIComponent(match[1]);
    const action = match[2];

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
