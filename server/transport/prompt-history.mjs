import { body, sendJson } from './http.mjs';

export function createPromptHistoryRoutes({ execute }) {
  return async ({ req, res, url }) => {
    if (url.pathname !== '/api/prompt-history' || !['GET', 'POST', 'DELETE'].includes(req.method)) return;
    const result = await execute({ operation: req.method, query: url.searchParams, input: req.method === 'GET' ? {} : await body(req) });
    return sendJson(res, result.status, result.value);
  };
}
