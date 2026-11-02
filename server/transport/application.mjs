import appInfo from '../../shared/app-info.cjs';
import appUpdate from '../../shared/app-update.cjs';
import { exportProfile, validateProfileBundle, restoreProfile } from '../profile-transfer.mjs';
import { providerFor, providers } from '../../shared/policies/providers.js';
import { uniqueProfileName, defaultProfileName } from '../../shared/policies/names.js';
import { sendJson, body } from '../http.mjs';
import { refreshSessionDefaults } from '../session-defaults.mjs';
import { copySettings } from '../creation-settings.mjs';
import { parseProxy } from '../proxy.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { agentEnv } from '../agent-env.mjs';
import { writeJson } from '../storage.mjs';
import { validateRetention } from '../session-lifecycle.mjs';

export function createApplicationRoutes({ DATA, sharedWorkspace, instances, loginProcesses, proxyProcesses, acpProcesses, formDefaults, importingProfiles, instanceHome, ensureProfile, initializeKiroCredentials, save, appSettings, SETTINGS_STORE, lifecycle, runtimeResources, runtimes, prepareKiro, cleanupAttachments, importProfile, sanitize, publish }) {
  return async ({ req, res, url, id, action, item }) => {
    if (url.pathname === '/api/profile-transfer' && req.method === 'GET') {
      const profiles = [...instances.values()].filter(item => !item.archived);
      if (profiles.some(item => importingProfiles.has(item.id) || loginProcesses.has(item.id))) throw new Error('账号正在登录或导入，请完成后再导出');
      return sendJson(res, 200, { format: 'fox-cli-profiles', version: 1, profiles: profiles.map(item => exportProfile(item, instanceHome(item.id))) });
    }
    if (url.pathname === '/api/profile-transfer' && req.method === 'POST') {
      const profiles = validateProfileBundle(await body(req, 20_000_000));
      for (const profile of profiles) if (profile.proxyUri) profile.proxyUri = JSON.stringify(parseProxy(profile.proxyUri));
      const created = [];
      try {
        for (const profile of profiles) {
          const id = randomUUID().slice(0, 8);
          const item = { id, name: uniqueProfileName(profile.name, [...instances.values(), ...created]), provider: profile.provider, settings: profile.settings, settingsSource: profile.settingsSource,  proxyUri: profile.proxyUri, proxyEnabled: profile.proxyEnabled, codexPath: 'codex', kiroPath: 'kiro-cli', singboxPath: 'sing-box', simulation: false, cwd: sharedWorkspace };
          created.push(item);
          ensureProfile(id); await restoreProfile(profile, instanceHome(id), stage => initializeKiroCredentials(item, stage));
        }
        for (const item of created) instances.set(item.id, item);
        for (const item of created) refreshSessionDefaults(item, appSettings.tools);
        save();
      } catch (error) {
        for (const item of created) { instances.delete(item.id); fs.rmSync(instanceHome(item.id), { recursive: true, force: true }); }
        throw error;
      }
      return sendJson(res, 201, { imported: created.length });
    }
    if (url.pathname === '/api/app-update' && req.method === 'GET') return sendJson(res, 200, { current: appInfo.version });
    if (url.pathname === '/api/app-update/check' && req.method === 'POST') return sendJson(res, 200, await appUpdate.checkUpdate(appInfo.version));
    if (url.pathname === '/api/settings') {
      if (req.method === 'GET') return sendJson(res, 200, { settings: appSettings });
      if (req.method === 'PATCH') {
        const data = await body(req);
        const cleanup = { ...appSettings.cleanup };
        for (const key of ['packages', 'orphans', 'versions', 'attachments']) {
          if (typeof data.cleanup?.[key] === 'boolean') cleanup[key] = data.cleanup[key];
        }
        const historyRetention = data.historyRetention ? validateRetention({ ...appSettings.historyRetention, ...data.historyRetention }) : appSettings.historyRetention;
        const tools = { ...appSettings.tools };
        if (data.tools) for (const [provider, patch] of Object.entries(data.tools)) {
          if (!providers[provider]) throw new Error('不支持的 CLI 类型');
          tools[provider] = copySettings(tools[provider], patch);
        }
        const next = { ...appSettings, tools, cleanup, ...(historyRetention ? { historyRetention } : {}) };
        writeJson(SETTINGS_STORE, next);
        Object.assign(appSettings, next);
        if (data.tools) {
          for (const item of instances.values()) {
            if (item.settingsSource !== 'global' || !data.tools[item.provider || 'kiro']) continue;
            refreshSessionDefaults(item, tools);
            publish(item.id, 'session-defaults', { settings: item.settings, settingsSource: item.settingsSource });
          }
          save();
        }
        return sendJson(res, 200, { settings: appSettings });
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/history-cleanup') return sendJson(res, 200, lifecycle.expirationPreview(url.searchParams.has('days') ? validateRetention({ enabled: true, days: Number(url.searchParams.get('days')) }) : undefined));
    if (req.method === 'POST' && url.pathname === '/api/history-cleanup') {
      const result = await lifecycle.cleanup();
      const native = await lifecycle.cleanupDeletedWorkspaces();
      return sendJson(res, 200, { ...result, nativeCleaned: native.cleaned, nativeSkipped: native.skipped, nativeErrors: native.errors });
    }
    if (req.method === 'GET' && url.pathname === '/api/history-clear') return sendJson(res, 200, lifecycle.archivedPreview());
    if (req.method === 'POST' && url.pathname === '/api/history-clear') return sendJson(res, 200, await lifecycle.clearArchived());
    if (req.method === 'PATCH' && url.pathname === '/api/defaults') {
      const data = await body(req);
      for (const key of ['simulation', 'trust-tools', 'cleanup-workspace']) if (typeof data[key] === 'boolean') formDefaults[key] = data[key];
      writeJson(SETTINGS_STORE, appSettings);
      return sendJson(res, 200, { formDefaults });
    }
    if (req.method === 'POST' && url.pathname === '/api/release') { const data = await body(req); if (instances.has(data.id)) { runtimeResources.release(data.id); } return sendJson(res, 200, { ok: true }); }
    if (req.method === 'GET' && url.pathname === '/api/runtimes') return sendJson(res, 200, { runtimes: runtimes.status() });
    if (req.method === 'POST' && url.pathname === '/api/runtimes/cleanup') {
      const data = await body(req);
      return sendJson(res, 200, runtimes.cleanup(data.kind));
    }
    if (req.method === 'POST' && url.pathname === '/api/runtimes/check') return sendJson(res, 200, { updates: await runtimes.checkUpdates() });
    const runtimeRoute = url.pathname.match(/^\/api\/runtimes\/(kiro-cli|sing-box|codex)\/(install|rollback|uninstall)$/);
    if (req.method === 'POST' && runtimeRoute) {
      const [, name, action] = runtimeRoute;
      if (action === 'uninstall') { runtimes.uninstall(name); return sendJson(res, 200, { runtimes: runtimes.status() }); }
      if (action === 'install') { runtimes.start(name, { user: true }).catch(() => {}); return sendJson(res, 202, { runtimes: runtimes.status() }); }
      const data = await body(req); await runtimes.rollback(name, data.version);
      return sendJson(res, 200, { runtimes: runtimes.status() });
    }
    if (req.method === 'POST' && url.pathname === '/api/cli-command') {
      const data = await body(req), item = instances.get(data.id);
      if (!item) return sendJson(res, 404, { error: '配置不存在' });
      if (item.provider !== 'codex') await prepareKiro(item, ensureProfile(item.id));
      const provider = providerFor(item);
      const env = agentEnv(instanceHome(item.id), {});
      return sendJson(res, 200, { binary: await runtimes.resolve(provider.binary, item[provider.pathKey]), env: Object.fromEntries(['HOME', 'USERPROFILE', 'KIRO_HOME', 'CODEX_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'APPDATA', 'LOCALAPPDATA'].map(key => [key, env[key]])) });
    }
    if (req.method === 'POST' && url.pathname === '/api/projects/cleanup') return sendJson(res, 200, lifecycle.cleanupOrphanProjects());
    if (req.method === 'POST' && url.pathname === '/api/attachments/cleanup') return sendJson(res, 200, cleanupAttachments());
    if (req.method === 'POST' && url.pathname === '/api/cleanup') {
      const root = path.join(DATA, 'profiles');
      // Only manager-owned direct children; never follow a replaced profiles root.
      if (fs.existsSync(root) && (fs.lstatSync(root).isSymbolicLink() || fs.realpathSync(root) !== path.resolve(root))) throw new Error('配置目录路径已改变，未清理');
      let cleaned = 0; const errors = [];
      for (const entry of fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }) : []) {
        const id = entry.name, item = instances.get(id);
        if ((item && !item.archived) || importingProfiles.has(id) || acpProcesses.has(id) || loginProcesses.has(id) || proxyProcesses.has(id)) continue;
        // Synchronous removal keeps profile creation and cleanup from interleaving.
        try {
          fs.rmSync(path.join(root, id), { recursive: true, force: true });
          if (item?.archived) instances.delete(id);
          cleaned++;
        } catch (error) { errors.push(`${id}：${error.message}`); }
      }
      for (const [id, item] of instances) if (item.archived && !fs.existsSync(instanceHome(id)) && !acpProcesses.has(id) && !loginProcesses.has(id) && !proxyProcesses.has(id)) instances.delete(id);
      save();
      const deleted = await lifecycle.cleanupDeletedWorkspaces();
      return sendJson(res, 200, { cleaned: cleaned + deleted.cleaned, skipped: deleted.skipped, errors: [...errors, ...deleted.errors] });
    }
    if (req.method === 'POST' && url.pathname === '/api/instances') {
      const data = await body(req);
      if (data.provider && !providers[data.provider]) throw new Error('不支持的 CLI 类型');
      const id = randomUUID().slice(0, 8);
      const cwd = sharedWorkspace;
      fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
      if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return sendJson(res, 400, { error: '工作目录不存在' });
      const item = { id, settingsSource: data.settings ? 'remembered' : 'global', settings: copySettings(appSettings.tools[data.provider || 'kiro'], data.settings), provider: data.provider || 'kiro', codexPath: data.codexPath || 'codex', simulation: data.simulation === true, name: String(data.name?.trim() || defaultProfileName(data.provider, instances.values())).slice(0, 48), cwd, kiroPath: data.kiroPath || 'kiro-cli', singboxPath: data.singboxPath || 'sing-box', proxyUri: '', proxyEnabled: true };
      let importResult;
      try { if (data.importPath && !item.simulation) importResult = await importProfile(String(data.importPath), id, item.provider); ensureProfile(id); } catch (error) { fs.rmSync(instanceHome(id), { recursive: true, force: true }); throw error; }
      item.name = uniqueProfileName(item.name, instances.values());
      try { instances.set(item.id, item); save(); } catch (error) { instances.delete(item.id); fs.rmSync(instanceHome(id), { recursive: true, force: true }); throw error; } return sendJson(res, 201, { instance: sanitize(item), loginImported: importResult?.loginImported });
    }

  };
}
