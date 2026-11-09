import { body, sendJson } from './http.mjs';

export function createLiveRoutes({ execute }) {
  return async ({ req, res, url, id, action }) => {
    if (action !== 'live' || !execute || !['GET', 'POST'].includes(req.method)) return;
    const input = req.method === 'POST' ? await body(req) : {};
    const sessionId = url.searchParams.get('sessionId') || input.sessionId;
    if (!sessionId) return sendJson(res, 400, { error: '需要 sessionId' });
    if (req.method === 'GET') return sendJson(res, 200, execute.snapshot(id, sessionId));
    let result;
    if (input.annotation) result = await execute.annotate(id, sessionId, input.annotation);
    else if (typeof input.autoRespond === 'boolean')
      result = execute.settings(id, sessionId, input.autoRespond);
    else result = execute.request(id, sessionId, input.request);
    return sendJson(res, 200, result);
  };
}
