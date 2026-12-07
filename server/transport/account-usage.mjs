import { sendJson } from './http.mjs';

export function createAccountUsageRoutes({ execute }) {
  return async ({ req, res, id, action, item }) => {
    if (req.method !== 'POST' || action !== 'usage') return;
    const result = await execute(id, item);
    return sendJson(res, result.status, result.value);
  };
}
