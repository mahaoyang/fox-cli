import { body, sendJson } from './http.mjs';

export function createTasksRoutes({ execute }) {
  return async ({ req, res, url, id, action, item }) => {
    let operation;
    if (req.method === 'GET' && action === 'tasks') operation = 'get-task';
    if (req.method === 'POST' && action === 'queue') operation = 'control-queue';
    if (req.method === 'GET' && action === 'model-options') operation = 'model-options';
    if (req.method === 'POST' && action === 'context') operation = 'context';
    if (req.method === 'POST' && action === 'cancel') operation = 'cancel';
    if (req.method === 'POST' && action === 'steer') operation = 'steer';
    if (['GET', 'POST'].includes(req.method) && action === 'background-task') operation = 'background-task';
    if (req.method === 'POST' && action === 'prompt') operation = 'prompt';
    if (req.method === 'POST' && action === 'model') operation = 'model';
    if (req.method === 'POST' && action === 'compact') operation = 'compact';
    if (req.method === 'POST' && action === 'mode') operation = 'mode';
    if (req.method === 'POST' && action === 'permission') operation = 'permission';
    if (!operation) return;
    const input = req.method === 'POST' ? await body(req, 1_000_000)
      : operation === 'background-task' ? { sessionId: url.searchParams.get('sessionId'), action: 'list' } : {};
    const result = await execute({ operation, input, query: url.searchParams, id, variant: action, item });
    if (!result) throw new Error(`Unhandled operation: ${operation}`);
    return sendJson(res, result.status, result.value);
  };
}
