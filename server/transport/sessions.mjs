import { WORK_BODY_BYTES } from '../../shared/contracts/work-state.js';
import { sendMedia } from './media.mjs';
import { body, sendJson } from './http.mjs';

export function createSessionsRoutes({ execute }) {
  return async ({ req, res, url, id, action, item }) => {
    let operation;
    if (action === 'experts') operation = ({ GET: 'read-experts', PATCH: 'configure-experts', POST: 'command-expert' })[req.method];
    if (req.method === 'POST' && action === 'transfer') operation = 'transfer';
    if (action === 'files' && ['GET','POST'].includes(req.method)) operation = req.method === 'POST' ? 'add-file' : url.searchParams.has('preview') ? 'preview-file' : 'search-files';
    if (req.method === 'GET' && action === 'session-transcript') operation = 'session-transcript';
    if (req.method === 'GET' && action === 'session-preview') operation = 'session-preview';
    if (req.method === 'GET' && action === 'export-sessions') operation = 'export-sessions';
    if (req.method === 'GET' && action === 'history-search') operation = 'history-search';
    if (req.method === 'GET' && action === 'history') operation = 'history';
    if (req.method === 'PATCH' && action === 'session-title') operation = 'session-title';
    if (req.method === 'GET' && action === 'work-state') operation = 'read-work-state';
    if (req.method === 'PATCH' && action === 'work-state') operation = 'work-state';
    if (req.method === 'PATCH' && action === 'history') operation = 'keep-history';
    if (req.method === 'GET' && action === 'clear') operation = 'clear-preview';
    if (req.method === 'POST' && ['clear', 'reset-context', 'sessions'].includes(action)) operation = 'create';
    if (req.method === 'POST' && action === 'select-session') operation = 'select-session';
    if (req.method === 'POST' && action === 'history-sync') operation = 'history-sync';
    if (req.method === 'POST' && action === 'resume-session') operation = 'resume-session';
    if (req.method === 'POST' && action === 'archive-session') operation = 'archive-session';
    if (req.method === 'POST' && action === 'delete-session') operation = 'delete-session';
    if (req.method === 'POST' && action === 'open-directory') operation = 'open-directory';
    if (!operation) return;
    const limit = operation === 'add-file' ? 15_000_000 : operation === 'work-state' ? WORK_BODY_BYTES : 1_000_000;
    const input = ['read-work-state', 'read-experts'].includes(operation) ? { sessionId: url.searchParams.get('sessionId') }
      : ['POST', 'PATCH', 'PUT'].includes(req.method) ? await body(req, limit) : {};
    const result = await execute({ operation, input, query: url.searchParams, id, variant: action, item });
    if (!result) throw new Error(`Unhandled operation: ${operation}`);
    if (operation === 'preview-file' && url.searchParams.get('media') === '1') return sendMedia(req, res, result);
    return sendJson(res, result.status, result.value);
  };
}
