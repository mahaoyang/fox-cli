import { body, sendJson } from './http.mjs';

export function createToolsRoutes({ toolsService, toolSettings = new Map(), toolCatalogFields = {} }) {
  return async ({ req, res, url }) => {
    if (!toolsService || !url.pathname.startsWith('/api/tools')) return;

    if (req.method === 'GET' && url.pathname === '/api/tools') {
      const tools = toolsService.list();
      const metadata = Object.entries(toolCatalogFields).map(([key, read]) => {
        try { return [key, read()]; }
        catch { return [key, null]; }
      });
      return sendJson(res, 200, {
        ...Object.fromEntries(metadata),
        tools,
        defaultTools: toolsService.getDefaultTools(tools),
      });
    }

    if (req.method === 'PUT' && url.pathname === '/api/tools/defaults') {
      const payload = await body(req);
      return sendJson(res, 200, toolsService.setDefaultTools(payload || {}));
    }

    const settingsMatch = /^\/api\/tools\/([^/]+)(\/import|\/export)?$/.exec(url.pathname);
    const settings = settingsMatch && toolSettings.get(settingsMatch[1]);
    if (settings) {
      const action = settingsMatch[2] || '';
      if (action === '/import' && req.method === 'POST' && settings.import) return sendJson(res, 200, await settings.import(await body(req) || {}));
      if (action === '/export' && req.method === 'GET' && settings.export) return sendJson(res, 200, await settings.export());
      if (!action && req.method === 'GET') return sendJson(res, 200, await settings.read());
      if (!action && req.method === 'PUT' && settings.save) return sendJson(res, 200, await settings.save(await body(req) || {}));
      if (!action && req.method === 'DELETE' && settings.clear) return sendJson(res, 200, await settings.clear());
      return sendJson(res, 405, { error: '操作不受支持' });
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
