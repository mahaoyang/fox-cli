import { providers } from '../../../shared/policies/providers.js';
import { uniqueProfileName, defaultProfileName } from '../../../shared/policies/names.js';
import { actionResult } from '../result.mjs';
import { refreshSessionDefaults } from '../../domain/session-defaults.mjs';
import { copySettings } from '../../domain/creation-settings.mjs';
import { randomUUID } from 'node:crypto';

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8');

export function createAccountRegistrationActions({ createZip, readZip, toolSettings, profileFiles, ensureWorkspace, ccrOrigin, saveDeepseekCredentials, exportProfile, validateProfileBundleHeader, validateProfileEntry, restoreProfile, parseProxy, profileState, sharedWorkspace, instances, loginProcesses, importingProfiles, instanceHome, ensureProfile, save, appSettings, importProfile, sanitize }) {
  async function importProfileEntries(bundleInput) {
    const entries = validateProfileBundleHeader(bundleInput);
    const created = [];
    const failures = [];
    for (const entry of entries) {
      let item;
      try {
        if (entry?.systemMode) throw new Error('本机模式账号不参与导入导出');
        const profile = validateProfileEntry(entry);
        if (profile.proxyUri) profile.proxyUri = JSON.stringify(parseProxy(profile.proxyUri));
        const id = randomUUID().slice(0, 8);
        item = { id, name: uniqueProfileName(profile.name, profile.provider, [...instances.values(), ...created]), provider: profile.provider, ...(profile.ccrUrl ? { ccrUrl: profile.ccrUrl } : {}), settings: profile.settings, settingsSource: profile.settingsSource, proxyUri: profile.proxyUri, proxyEnabled: profile.proxyEnabled, codexPath: 'codex', kiroPath: 'kiro-cli', singboxPath: 'sing-box', simulation: false, cwd: sharedWorkspace };
        ensureProfile(id); await restoreProfile(profile, instanceHome(id));
        created.push(item);
      } catch (error) {
        if (item) { try { profileFiles.discardProfile(item.id); } catch {} }
        failures.push({ name: typeof entry?.name === 'string' ? entry.name.slice(0, 48) : '', provider: ['kiro', 'codex', 'deepseek', 'ccr', 'antigravity', 'claude'].includes(entry?.provider) ? entry.provider : '', error: error?.message || '导入失败' });
      }
    }
    try {
      for (const item of created) profileState.put(item);
      for (const item of created) refreshSessionDefaults(item, appSettings.tools);
      if (created.length) save();
    } catch (error) {
      for (const item of created) { profileState.remove(item.id); profileFiles.discardProfile(item.id); }
      throw error;
    }
    return { imported: created.length, failures };
  }

  return async ({ operation: command, input = {}, query = new URLSearchParams() }) => {
    if (command === 'export-profiles') {
      const profiles = [...instances.values()].filter(item => !item.archived && !item.systemMode);
      if (profiles.some(item => importingProfiles.has(item.id) || loginProcesses.has(item.id))) throw new Error('账号正在登录或导入，请完成后再导出');
      const payload = { format: 'fox-cli-profiles', version: 1, profiles: profiles.map(item => exportProfile(item, instanceHome(item.id))) };
      if (query.get('format') !== 'zip') return actionResult(200, payload);
      const cloudProviders = {};
      if (toolSettings?.entries) {
        for (const [key, setting] of toolSettings.entries()) {
          if (!setting?.export) continue;
          try {
            if (setting.read) {
              const state = await setting.read();
              if (!state?.configured) continue;
            }
            const exported = await setting.export();
            if (exported) cloudProviders[key] = exported;
          } catch {}
        }
      }
      const hasProfiles = payload.profiles.length > 0;
      const hasCloud = Object.keys(cloudProviders).length > 0;
      if (!hasProfiles && !hasCloud) return actionResult(400, { error: '没有可导出的配置' });
      const zipEntries = [
        { name: 'profiles.json', data: utf8Encoder.encode(`${JSON.stringify(payload, null, 2)}\n`) },
      ];
      if (hasCloud) {
        zipEntries.push({ name: 'cloud-providers.json', data: utf8Encoder.encode(`${JSON.stringify(cloudProviders, null, 2)}\n`) });
      }
      return actionResult(200, {
        zip: createZip(zipEntries),
        filename: `Fox-CLI-config-${new Date().toISOString().slice(0, 10)}.zip`,
      });
    }
    if (command === 'import-profiles') {
      if (input?.zipBuffer instanceof Uint8Array) {
        let entries;
        try {
          entries = readZip(input.zipBuffer, { maxBytes: input.maxBytes });
        } catch (error) {
          return actionResult(400, { error: error.message });
        }
        const profileEntry = entries.find(e => e.name === 'profiles.json');
        const cloudEntry = entries.find(e => e.name === 'cloud-providers.json');
        if (!profileEntry && !cloudEntry) {
          return actionResult(400, { error: 'ZIP 配置文件缺少 profiles.json 或 cloud-providers.json' });
        }
        let profilePayload = null;
        if (profileEntry) {
          try { profilePayload = JSON.parse(utf8Decoder.decode(profileEntry.data)); }
          catch { return actionResult(400, { error: 'profiles.json 格式无效' }); }
          if (profilePayload?.format !== 'fox-cli-profiles' || profilePayload.version !== 1 || !Array.isArray(profilePayload.profiles)) {
            return actionResult(400, { error: '不是受支持的 Fox CLI 配置文件' });
          }
        }
        let cloudProvidersPayload = null;
        if (cloudEntry) {
          try { cloudProvidersPayload = JSON.parse(utf8Decoder.decode(cloudEntry.data)); }
          catch { return actionResult(400, { error: '第三方服务配置 JSON 格式无效' }); }
          if (!cloudProvidersPayload || typeof cloudProvidersPayload !== 'object' || Array.isArray(cloudProvidersPayload)) {
            return actionResult(400, { error: '第三方服务配置格式无效' });
          }
        }
        let imported = 0;
        const failures = [];
        if (Array.isArray(profilePayload?.profiles) && profilePayload.profiles.length > 0) {
          const resProfiles = await importProfileEntries(profilePayload);
          imported = resProfiles.imported;
          failures.push(...resProfiles.failures);
        }
        let cloudImported = 0;
        if (cloudProvidersPayload) {
          for (const [key, cfg] of Object.entries(cloudProvidersPayload)) {
            const setting = toolSettings?.get?.(key);
            if (!setting?.import || !cfg) continue;
            try {
              await setting.import({ text: JSON.stringify(cfg) });
              cloudImported += 1;
            } catch (err) {
              failures.push({ name: key, error: err?.message || '导入失败' });
            }
          }
        }
        return actionResult(201, { imported, cloudImported, failures });
      }
      return actionResult(201, await importProfileEntries(input));
    }
    if (command === 'create-profile') {
      const data = input;
      if (data.provider && !providers[data.provider]) throw new Error('不支持的 CLI 类型');
      const id = randomUUID().slice(0, 8);
      const cwd = sharedWorkspace;
      if (!ensureWorkspace(cwd, { create: true })) return actionResult(400, { error: '工作目录不存在' });
      const provider = data.provider || 'kiro';
      const systemMode = data.systemMode === true;
      if (systemMode && ['deepseek', 'ccr'].includes(provider)) throw new Error('此提供商不支持本机系统模式');
      if (systemMode && data.simulation === true) throw new Error('本机系统模式与测试模式不能同时开启');
      if (systemMode && data.importPath) throw new Error('本机系统模式直接复用本机 CLI，无需导入目录');
      const item = { id, settingsSource: data.settings ? 'remembered' : 'global', settings: copySettings(appSettings.tools[provider], data.settings), provider, codexPath: data.codexPath || 'codex', simulation: systemMode ? false : data.simulation === true, ...(systemMode ? { systemMode: true } : {}), name: data.name?.trim() || '', cwd, kiroPath: data.kiroPath || 'kiro-cli', singboxPath: data.singboxPath || 'sing-box', proxyUri: '', proxyEnabled: true };
      let importResult;
      try {
        if (item.provider === 'ccr') item.ccrUrl = ccrOrigin(data.ccrUrl);
        if (data.importPath && ['deepseek', 'ccr'].includes(item.provider)) throw new Error('此提供商请使用 API Key');
        if (data.importPath && !item.simulation) importResult = await importProfile(String(data.importPath), id, item.provider);
        ensureProfile(id);
        if (['deepseek', 'ccr'].includes(item.provider) && !item.simulation) saveDeepseekCredentials(instanceHome(id), data.apiKey, item.provider);
      } catch (error) { profileFiles.discardProfile(id); throw error; }
      item.name = item.name
        ? uniqueProfileName(item.name, provider, instances.values())
        : defaultProfileName(provider, instances.values(), systemMode);
      try { profileState.put(item); save(); } catch (error) { profileState.remove(item.id); profileFiles.discardProfile(id); throw error; }
      return actionResult(201, { instance: sanitize(item), loginImported: importResult?.loginImported });
    }
  };
}
