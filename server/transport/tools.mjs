import { body, sendJson } from './http.mjs';

export function createToolsRoutes({ toolsService }) {
  return async ({ req, res, url }) => {
    if (!toolsService || !url.pathname.startsWith('/api/tools')) return;

    if (req.method === 'GET' && url.pathname === '/api/tools') {
      return sendJson(res, 200, {
        tools: toolsService.list(),
        defaultTools: toolsService.getDefaultTools(),
        channelBridge: toolsService.getChannelBridge(),
      });
    }

    if (req.method === 'PUT' && url.pathname === '/api/tools/defaults') {
      const payload = await body(req);
      return sendJson(res, 200, toolsService.setDefaultTools(payload || {}));
    }

    if (req.method === 'GET' && url.pathname === '/api/tools/compshare-config') {
      return sendJson(res, 200, toolsService.getCompshareConfig());
    }

    if (req.method === 'PUT' && url.pathname === '/api/tools/compshare-config') {
      const payload = await body(req);
      return sendJson(res, 200, toolsService.saveCompshareConfig(payload || {}));
    }

    if (req.method === 'POST' && url.pathname === '/api/tools/compshare-config/import') {
      const payload = await body(req);
      return sendJson(res, 200, toolsService.importCompshareConfig(payload || {}));
    }

    if (req.method === 'DELETE' && url.pathname === '/api/tools/compshare-config') {
      return sendJson(res, 200, toolsService.clearCompshareConfig());
    }

    if (req.method === 'GET' && url.pathname === '/api/tools/xiangongyun-config') {
      return sendJson(res, 200, toolsService.getXiangongyunConfig());
    }

    if (req.method === 'PUT' && url.pathname === '/api/tools/xiangongyun-config') {
      const payload = await body(req);
      return sendJson(res, 200, toolsService.saveXiangongyunConfig(payload || {}));
    }

    if (req.method === 'POST' && url.pathname === '/api/tools/xiangongyun-config/import') {
      const payload = await body(req);
      return sendJson(res, 200, toolsService.importXiangongyunConfig(payload || {}));
    }

    if (req.method === 'DELETE' && url.pathname === '/api/tools/xiangongyun-config') {
      return sendJson(res, 200, toolsService.clearXiangongyunConfig());
    }

    if (req.method === 'POST' && url.pathname === '/api/tools') {
      const payload = await body(req);
      return sendJson(res, 200, toolsService.add(payload || {}));
    }

    const deleteMatch = url.pathname.match(/^\/api\/tools\/([^/]+)$/);
    if (req.method === 'DELETE' && deleteMatch) {
      const id = decodeURIComponent(deleteMatch[1]);
      return sendJson(res, 200, toolsService.remove(id));
    }
  };
}
