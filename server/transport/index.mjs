import { createPromptHistoryRoutes } from './prompt-history.mjs';
import { checkAccess } from './access.mjs';
import { createStaticHandler } from './static.mjs';
import { sendJson, body } from './http.mjs';
import { createSessionsRoutes } from './sessions.mjs';
import { createTasksRoutes } from './tasks.mjs';
import { createProfilesRoutes } from './profiles.mjs';
import { createApplicationRoutes } from './application.mjs';
import { createToolsRoutes } from './tools.mjs';
import { SESSION_REPLY_STREAM } from './events.mjs';

export function createHttpHandler(deps) {
  const { ROOT, packedAssets, queries, eventStreams } = deps;
  const promptHistoryRoutes = createPromptHistoryRoutes({ execute: deps.promptHistory });
  const serveStatic = createStaticHandler(ROOT, packedAssets);
  const applicationRoutes = createApplicationRoutes({ execute: deps.actions?.application });
  const componentRoutes = deps.componentRoutes ?? [];
  const toolsRoutes = createToolsRoutes(deps);
  const profileRoutes = [...(deps.componentProfileRoutes ?? []), createSessionsRoutes({ execute: deps.actions?.sessions }), createTasksRoutes({ execute: deps.actions?.tasks }), createProfilesRoutes({ execute: deps.actions?.profiles })];
return async (req, res) => {
  try {
  const denied = checkAccess(req, deps.accessToken);
  if (denied) return sendJson(res, denied.status, { error: denied.error });
  let url;
  try { url = new URL(req.url, `http://${req.headers.host || 'localhost'}`); }
  catch { return sendJson(res, 400, { error: '请求地址无效' }); }
  if (req.method === 'PUT' && url.pathname === '/api/order/instances') {
    try {
      const { ids } = await body(req);
      await deps.orderProfiles(ids);
      return sendJson(res, 200, { ok: true });
    } catch (error) { return sendJson(res, 400, { error: error.message || String(error) }); }
  }
  if (req.method === 'GET' && url.pathname === '/api/components') {
    res.setHeader('Cache-Control', 'no-store');
    return sendJson(res, 200, deps.componentAvailability?.() ?? {});
  }
  if (url.pathname === '/api/session-tags' && ['GET', 'POST'].includes(req.method)) {
    const input = req.method === 'GET' ? { action: 'tags' } : await body(req);
    return sendJson(res, 200, await deps.sessionTags.execute(input));
  }
  if (req.method === 'GET' && url.pathname === '/api/state') {
    const state = queries.state();
    try { state.components = deps.componentAvailability?.(); }
    catch { /* The frontend can retry the independent availability endpoint. */ }
    return sendJson(res, 200, state);
  }
  if (req.method === 'GET' && url.pathname === '/api/session-replies/events') {
    const tags = await deps.sessionTags?.execute({ action: 'tags' });
    if (res.destroyed) return;
    eventStreams.attach(req, res, SESSION_REPLY_STREAM, queries.sessionReplies(), {
      lease: false,
      initialEvents: [
        ['expert-session', deps.mainBot?.() ?? null],
        ['session-titles', queries.sessionTitles()],
        ...(tags ? [['session-tags', tags]] : []),
        ['conversation-write-status', deps.conversationWriteStatus?.() ?? null],
        ['background', deps.backgroundActivity?.() ?? []],
      ],
    });
    return;
  }
  if (req.method === 'GET' && url.pathname.startsWith('/api/events/')) {
    const id = url.pathname.split('/').pop(), ready = queries.ready(id);
    if (!ready) return sendJson(res, 404, { error: '实例不存在' });
    eventStreams.attach(req, res, id, ready, { envelope: url.searchParams.get('format') === 'envelope' }); return;
  }
  await promptHistoryRoutes({ req, res, url });
  if (res.headersSent) return;
  for (const route of componentRoutes) {
    await route({ req, res, url, body, sendJson });
    if (res.headersSent) return;
  }
  await toolsRoutes({ req, res, url });
  if (res.headersSent) return;
  const match = url.pathname.match(/^\/api\/instances\/([^/]+)(?:\/(.*))?$/);
    await applicationRoutes({ req, res, url });
    if (res.headersSent) return;
    if (match) {
      const [, id, action] = match; const item = queries.profile(id);
      if (!item) return sendJson(res, 404, { error: '实例不存在' });
      if (req.method === 'GET' && action === 'compact') {
        const job = queries.compact(id, url.searchParams.get('sessionId'), url.searchParams.get('jobId'));
        return job
          ? sendJson(res, 200, job)
          : sendJson(res, 404, { error: '压缩任务不存在或已过期，请检查会话状态' });
      }
      for (const route of profileRoutes) {
        await route({ req, res, url, id, action, item });
        if (res.headersSent) return;
      }
    }
    if (req.method === 'GET' || req.method === 'HEAD') return await serveStatic(req, res, url);
    sendJson(res, 404, { error: 'not found' });
  } catch (error) { if (res.headersSent) { res.destroy(); return; } if (!res.headersSent && !res.destroyed) sendJson(res, error.status || 500, { error: error.message || String(error), ...(error.code ? { code: error.code } : {}) }); }
};
}
