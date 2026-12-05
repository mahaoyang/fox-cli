import { body, sendJson } from './http.mjs';

export function createToolsRoutes({ toolsService }) {
  return async ({ req, res, url }) => {
    if (!toolsService || !url.pathname.startsWith('/api/tools')) return;

    if (req.method === 'GET' && url.pathname === '/api/tools') {
      return sendJson(res, 200, {
        tools: toolsService.list(),
        channelBridge: toolsService.getChannelBridge(),
      });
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
