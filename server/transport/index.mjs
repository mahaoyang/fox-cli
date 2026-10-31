import { sendJson, body, mime } from '../http.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { createSessionsRoutes } from './sessions.mjs';
import { createTasksRoutes } from './tasks.mjs';
import { createProfilesRoutes } from './profiles.mjs';
import { createApplicationRoutes } from './application.mjs';

// Stable per-machine seed for pool ordering; only a hash ever leaves the server.
function machineSeed() {
  let raw = '';
  try { raw = fs.readFileSync('/etc/machine-id', 'utf8').trim(); } catch {}
  if (!raw) raw = [os.hostname(), os.userInfo().username, os.platform(), os.homedir()].join('|');
  return crypto.createHash('sha256').update('fox-cli-pool:' + raw).digest('hex').slice(0, 32);
}
const MACHINE_ID = machineSeed();

export function createHttpHandler(deps) {
  const { ROOT, instances, save, streams, acpProcesses, sessions, activeSessionIds, formDefaults, DATA, sanitize, runtimeResources, lifecycle, importingProfiles, compaction, runner, queueService } = deps;
  const applicationRoutes = createApplicationRoutes(deps);
  const profileRoutes = [createSessionsRoutes(deps), createTasksRoutes(deps), createProfilesRoutes(deps)];
return async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'PUT' && url.pathname === '/api/order/instances') {
    try {
      const { ids } = await body(req);
      const visible = [...instances.values()].filter(item => !item.archived);
      if (!Array.isArray(ids) || ids.length !== visible.length || new Set(ids).size !== ids.length || ids.some(id => !visible.some(item => item.id === id))) return sendJson(res, 400, { error: '配置排序数据无效' });
      const order = new Map(ids.map((id, index) => [id, index]));
      const sorted = [...instances.values()].sort((a, b) => {
        if (Boolean(a.archived) !== Boolean(b.archived)) return a.archived ? 1 : -1;
        return (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0);
      });
      instances.clear();
      for (const item of sorted) instances.set(item.id, item);
      save(); // instances.json is an atomic, ID-stable ordered array.
      return sendJson(res, 200, { ok: true });
    } catch (error) { return sendJson(res, 400, { error: error.message || String(error) }); }
  }
  if (req.method === 'GET' && url.pathname === '/api/state') return sendJson(res, 200, { instances: [...instances.values()].filter(item => !item.archived).map(sanitize), formDefaults, dataDir: DATA, defaultImportPath: os.homedir(), machineId: MACHINE_ID });
  if (req.method === 'GET' && url.pathname.startsWith('/api/events/')) {
    const id = url.pathname.split('/').pop(); if (!instances.has(id)) return sendJson(res, 404, { error: '实例不存在' });
    req.socket.setNoDelay(true);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no', connection: 'keep-alive' });
    res.flushHeaders(); res.write(`event: ready\ndata: ${JSON.stringify({ settings: instances.get(id).settings, settingsSource: instances.get(id).settingsSource, status: acpProcesses.has(id) ? 'running' : 'stopped', sessionId: sessions.get(id), activeSessionIds: activeSessionIds(id), tasks: runner.list(id), queues: queueService.list(id) })}\n\n`);
    if (!streams.has(id)) streams.set(id, new Set()); streams.get(id).add(res); runtimeResources.attached(id); res.on('close', () => { streams.get(id)?.delete(res); if (!streams.get(id)?.size) { streams.delete(id); if (instances.has(id)) runtimeResources.detached(id); } }); return;
  }
  const match = url.pathname.match(/^\/api\/instances\/([^/]+)(?:\/(.*))?$/);
  try {
    await applicationRoutes({ req, res, url });
    if (res.headersSent) return;
    if (match) {
      const [, id, action] = match; const item = instances.get(id); if (lifecycle.isLocked(id) && (req.method === 'DELETE' || ['stop', 'login', 'release'].includes(action) || (req.method === 'PATCH' && !action))) return sendJson(res, 409, { error: '会话正在处理，请稍后重试' }); if (!item) return sendJson(res, 404, { error: '实例不存在' });
      if (req.method === 'GET' && action === 'compact') {
        const job = compaction.get(id, url.searchParams.get('sessionId'));
        return job && job.jobId === url.searchParams.get('jobId')
          ? sendJson(res, 200, job)
          : sendJson(res, 404, { error: '压缩任务不存在或已过期，请检查会话状态' });
      }
      if (lifecycle.isProfileLocked(id) && req.method !== 'GET' && !['cancel', 'permission'].includes(action)) return sendJson(res, 409, { error: '配置正在处理，请稍后重试' });
      if (importingProfiles.has(id) && req.method !== 'GET') return sendJson(res, 409, { error: '配置正在导入，请稍后重试' });
      for (const route of profileRoutes) {
        await route({ req, res, url, id, action, item });
        if (res.headersSent) return;
      }
    }
    if (req.method === 'GET') {
      if (url.pathname.startsWith('/shared/policies/')) {
        const relative = decodeURIComponent(url.pathname.slice('/shared/policies/'.length));
        const root = path.join(ROOT, 'shared', 'policies');
        const file = path.resolve(root, relative);
        if (!file.startsWith(root + path.sep) || !file.endsWith('.js')) return sendJson(res, 403, { error: 'forbidden' });
        const data = await fs.promises.readFile(file);
        res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-cache' }); return res.end(data);
      }
      if (url.pathname === '/theme-policy.js') {
        const data = await fs.promises.readFile(path.join(ROOT, 'shared', 'theme-policy.cjs'));
        res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-cache' }); return res.end(data);
      }
      const target = url.pathname === '/' ? '/index.html' : url.pathname;
      const file = path.join(ROOT, 'public', path.normalize(target).replace(/^([/\\]|\.\.(?:[/\\]|$))+/, ''));
      if (!file.startsWith(path.join(ROOT, 'public'))) return sendJson(res, 403, { error: 'forbidden' });
      const data = await fs.promises.readFile(file); res.writeHead(200, { 'content-type': mime(file), 'cache-control': 'no-cache' }); return res.end(data);
    }
    sendJson(res, 404, { error: 'not found' });
  } catch (error) { if (!res.headersSent && !res.destroyed) sendJson(res, error.status || 500, { error: error.message || String(error), ...(error.code ? { code: error.code } : {}) }); }
};
}
