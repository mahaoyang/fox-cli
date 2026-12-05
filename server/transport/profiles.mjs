import { body, sendJson } from './http.mjs';

export function createProfilesRoutes({ execute, terminal }) {
  return async ({ req, res, url, id, action, item }) => {
    let operation;
    if (req.method === 'GET' && action === 'session-defaults') operation = 'get-defaults';
    if (req.method === 'PATCH' && action === 'session-defaults') operation = 'update-defaults';
    if (req.method === 'GET' && action === 'proxy-diagnostics') operation = 'proxy-diagnostics';
    if (req.method === 'POST' && action === 'proxy-import') operation = 'proxy-import';
    if (req.method === 'GET' && action === 'proxy-exit') operation = 'proxy-exit';
    if (req.method === 'PATCH' && !action) operation = 'update';
    if (req.method === 'POST' && action === 'login') operation = 'login';
    if (req.method === 'POST' && action === 'login-cancel') operation = 'login-cancel';
    if (req.method === 'POST' && action === 'login-input') operation = 'login-input';
    if (req.method === 'POST' && action === 'start') operation = 'start';
    if (req.method === 'POST' && action === 'stop') operation = 'stop';
    if (req.method === 'DELETE' && !action) operation = 'delete';
    if (!operation) return;
    const input = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await body(req, 1_000_000) : {};
    const result = await execute({ operation, input, query: url.searchParams, id, variant: action, item });
    if (!result) throw new Error(`Unhandled operation: ${operation}`);
    if (operation === 'delete') terminal?.stop(id);
    return sendJson(res, result.status, result.value);
  };
}
