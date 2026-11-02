import { uniqueProfileName } from '../../shared/policies/names.js';
import { sendJson, body } from '../http.mjs';
import { refreshSessionDefaults, rememberSessionDefaults } from '../session-defaults.mjs';
import { copySettings } from '../creation-settings.mjs';
import { parseProxy, waitForPort } from '../proxy.mjs';
import { proxyNodes, exitInfo } from '../../proxy-tools.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export function createProfilesRoutes({ DATA, managedWorkspace, proxyDiagnostics, forgetProxyDiagnostics, runner, queueService, instances, streams, loginProcesses, proxyProcesses, acpProcesses, importingProfiles, instanceHome, save, lifecycle, runtimeResources, importProfile, conversations, sessions, saveConversations, sanitize, startAcp, kiroModelRefreshes, kiroModels, hasActivePrompt, markDisconnected, publish, stopAcpAndWait, compactWaiters, starts, codexLogin, checkProxyConfig, startLogin, stopChild, initializations, diagnostics, proxyDefaults, startProxy, appSettings }) {
  return async ({ req, res, url, id, action, item }) => {
      if (req.method === 'GET' && action === 'session-defaults') return sendJson(res, 200, { settings: item.settings, settingsSource: item.settingsSource });
      if (req.method === 'PATCH' && action === 'session-defaults') {
        const data = await body(req);
        if (data.reset === true) {
          item.settingsSource = 'global';
          refreshSessionDefaults(item, appSettings.tools);
        } else {
          const entry = data.sessionId ? conversations.get(id)?.get(data.sessionId) : null;
          if (data.sessionId && (!entry || entry.archivedAt)) return sendJson(res, 404, { error: '会话不存在' });
          if (!data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings) || !Object.keys(data.settings).length) return sendJson(res, 400, { error: '参数不能为空' });
          rememberSessionDefaults(item, entry, data.settings);
        }
        save();
        const result = { settings: item.settings, settingsSource: item.settingsSource };
        publish(id, 'session-defaults', result);
        return sendJson(res, 200, result);
      }

      if (req.method === 'GET' && action === 'proxy-diagnostics') return sendJson(res, 200, proxyDiagnostics(id));
      if (req.method === 'POST' && action === 'proxy-import') { const data = await body(req); return sendJson(res, 200, { nodes: proxyNodes(String(data.content || '')) }); }

      if (req.method === 'GET' && action === 'proxy-exit') {
        let proxy;
        if (proxyProcesses.has(id) && proxyProcesses.get(id).proxyUri !== item.proxyUri) throw new Error('代理已更改，请重连后检测');
        if (item.proxyUri) { if (item.proxyEnabled === false) throw new Error('代理已暂停，此配置禁止直连'); proxy = await startProxy(item); await waitForPort(Number(new URL(proxy).port)); }
        return sendJson(res, 200, await exitInfo(proxy));
      }

      if (req.method === 'PATCH' && !action) { const data = await body(req); const nextSettings = data.settings ? copySettings(item.settings, data.settings) : item.settings; let importResult; if (data.importPath) {
        if (hasActivePrompt(id) || [...compactWaiters.keys()].some(key => key.startsWith(`${id}:`))) return sendJson(res, 409, { error: '请等待回复或压缩完成后再导入' });
        importingProfiles.add(id);
        const stagingId = `import-${randomUUID()}`;
        try {
          importResult = await importProfile(String(data.importPath), stagingId, item.provider);
          if (starts.has(id)) await starts.get(id).catch(() => {});
          if (item.provider === 'codex') await codexLogin.cancel(id);
          await stopAcpAndWait(id);
          await Promise.all([stopAcpAndWait(id, loginProcesses), stopAcpAndWait(id, proxyProcesses)]);
          markDisconnected(id);
          publish(id, 'status', { status: 'stopped', loginPending: false });
          for (const entry of (item.provider === 'codex' ? ['.codex'] : ['.kiro', '.config/kiro', '.local/share/kiro-cli', 'AppData/Local/kiro-cli', 'AppData/Roaming/kiro-cli'])) {
            const src = path.join(instanceHome(stagingId), entry);
            if (fs.existsSync(src)) { fs.mkdirSync(path.dirname(path.join(instanceHome(id), entry)), { recursive: true }); await fs.promises.cp(src, path.join(instanceHome(id), entry), { recursive: true }); }
          }
        } finally { importingProfiles.delete(id); fs.rmSync(instanceHome(stagingId), { recursive: true, force: true }); }
      } if (data.proxyUri) { const outbound = parseProxy(data.proxyUri); await checkProxyConfig(item, outbound); data.proxyUri = JSON.stringify(outbound); } if (data.cwd !== undefined) return sendJson(res, 400, { error: '请在新建会话时指定工作目录' }); if ((data.proxyUri !== undefined && data.proxyUri !== item.proxyUri) || (data.proxyEnabled !== undefined && Boolean(data.proxyEnabled) !== item.proxyEnabled)) {
        await stopAcpAndWait(id); await stopAcpAndWait(id, loginProcesses); await stopAcpAndWait(id, proxyProcesses);
        markDisconnected(id); publish(id, 'status', { status: 'stopped', loginPending: false });
      }
      item.settings = nextSettings; if (data.settings) item.settingsSource = 'remembered'; item.name = uniqueProfileName(data.name || item.name, instances.values(), id); item.codexPath = data.codexPath || item.codexPath; item.kiroPath = data.kiroPath || item.kiroPath; item.singboxPath = data.singboxPath || item.singboxPath; if (data.proxyUri !== undefined) item.proxyUri = data.proxyUri; if (data.proxyEnabled !== undefined) item.proxyEnabled = Boolean(data.proxyEnabled); save(); return sendJson(res, 200, { instance: sanitize(item), loginImported: importResult?.loginImported }); }

      if (req.method === 'POST' && action === 'login') { if (item.simulation) return sendJson(res, 400, { error: '模拟配置无需登录，直接连接即可' }); await startLogin(item, await body(req)); return sendJson(res, 200, { ok: true }); }

      if (req.method === 'POST' && action === 'login-cancel') { if (item.provider === 'codex') await codexLogin.cancel(id); stopChild(loginProcesses, id); if (!acpProcesses.has(id)) stopChild(proxyProcesses, id); publish(id, 'login-exit', { cancelled: true }); publish(id, 'status', { status: acpProcesses.has(id) ? 'running' : 'stopped', sessionId: sessions.get(id) || null }); return sendJson(res, 200, { ok: true }); }

      if (req.method === 'POST' && action === 'login-input') { const data = await body(req); const proc = loginProcesses.get(id); if (!proc) return sendJson(res, 409, { error: '登录流程未运行' }); proc.stdin.write(`${String(data.text || '').slice(0, 120)}\n`); return sendJson(res, 200, { ok: true }); }

      if (req.method === 'POST' && action === 'start') { const data = await body(req); const target = data.sessionId || sessions.get(id); const result = target ? { init: initializations.get(id), entry: await lifecycle.select(id, target, true) } : await startAcp(item); setTimeout(() => { void lifecycle.cleanup().then(() => lifecycle.cleanupDeletedWorkspaces()).catch(() => {}); }, 1000).unref(); return sendJson(res, 200, { ...result, init: initializations.get(id), session: target ? conversations.get(id)?.get(target)?.session : undefined }); }

      if (req.method === 'POST' && action === 'stop') { await stopAcpAndWait(id); stopChild(proxyProcesses, id); stopChild(loginProcesses, id); markDisconnected(id); publish(id, 'status', { status: 'stopped' }); return sendJson(res, 200, { ok: true }); }

      if (req.method === 'DELETE' && !action) return await lifecycle.exclusive(id, async () => {
        const home = instanceHome(id);
        if (fs.existsSync(home) && (fs.lstatSync(home).isSymbolicLink() || fs.realpathSync(home) !== path.resolve(home))) return sendJson(res, 403, { error: '配置目录路径已改变，禁止删除' });
        await Promise.all([stopAcpAndWait(id), stopAcpAndWait(id, proxyProcesses), stopAcpAndWait(id, loginProcesses)]);
        await fs.promises.rm(instanceHome(id), { recursive: true, force: true });
        // Session directories sit in the shared root, so they outlive the home folder; remove the ones nothing else uses.
        const within = (a, b) => { const r = path.relative(path.resolve(a), path.resolve(b)); return r === '' || (!r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r)); };
        for (const entry of conversations.get(id)?.values() || []) {
          await fs.promises.rm(path.join(DATA, 'attachments', encodeURIComponent(entry.sessionId).replace(/\./g, '%2E')), { recursive: true, force: true });
          if (entry.source === 'imported' || !entry.cwd || !managedWorkspace(entry.cwd)) continue;
          const used = [...conversations].some(([other, rows]) => other !== id && [...rows.values()].some(row => row.cwd && (within(entry.cwd, row.cwd) || within(row.cwd, entry.cwd))));
          if (!used) await fs.promises.rm(entry.cwd, { recursive: true, force: true });
        }
        forgetProxyDiagnostics(id); runtimeResources.forget(id); runner.forget(id); queueService.forget(id); kiroModels.delete(id); kiroModelRefreshes.delete(id);
        lifecycle.forgetProfile(id); instances.delete(id); sessions.delete(id); conversations.delete(id); initializations.delete(id); diagnostics.delete(id); proxyDefaults.delete(id); save(); saveConversations();
        for (const response of streams.get(id) || []) response.end(); streams.delete(id);
        return sendJson(res, 200, { ok: true });
      });
  };
}
