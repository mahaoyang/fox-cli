import { saveFactoryCredentials } from '../../infrastructure/providers/factory-credentials.mjs';
import { saveDeepseekCredentials } from '../../infrastructure/providers/deepseek-credentials.mjs';
import { exportProfile, validateProfileBundleHeader, validateProfileEntry, restoreProfile } from '../../infrastructure/files/profile-transfer.mjs';
import { providers } from '../../../shared/policies/providers.js';
import { uniqueProfileName, defaultProfileName } from '../../../shared/policies/names.js';
import { actionResult } from '../result.mjs';
import { refreshSessionDefaults } from '../../domain/session-defaults.mjs';
import { copySettings } from '../../domain/creation-settings.mjs';
import { parseProxy } from '../../infrastructure/network/proxy.mjs';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

export function createAccountRegistrationActions({ profileState, sharedWorkspace, instances, loginProcesses, importingProfiles, instanceHome, ensureProfile, initializeKiroCredentials, save, appSettings, importProfile, sanitize }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
    if (command === 'export-profiles') {
      const profiles = [...instances.values()].filter(item => !item.archived);
      if (profiles.some(item => importingProfiles.has(item.id) || loginProcesses.has(item.id))) throw new Error('账号正在登录或导入，请完成后再导出');
      return actionResult( 200, { format: 'fox-cli-profiles', version: 1, profiles: profiles.map(item => exportProfile(item, instanceHome(item.id))) });
    }
    if (command === 'import-profiles') {
      const entries = validateProfileBundleHeader(input);
      const created = [];
      const failures = [];
      for (const entry of entries) {
        let item;
        try {
          const profile = validateProfileEntry(entry);
          if (profile.proxyUri) profile.proxyUri = JSON.stringify(parseProxy(profile.proxyUri));
          const id = randomUUID().slice(0, 8);
          item = { id, name: uniqueProfileName(profile.name, [...instances.values(), ...created]), provider: profile.provider, settings: profile.settings, settingsSource: profile.settingsSource,  proxyUri: profile.proxyUri, proxyEnabled: profile.proxyEnabled, codexPath: 'codex', kiroPath: 'kiro-cli', singboxPath: 'sing-box', simulation: false, cwd: sharedWorkspace };
          ensureProfile(id); await restoreProfile(profile, instanceHome(id));
          created.push(item);
        } catch (error) {
          if (item) { try { fs.rmSync(instanceHome(item.id), { recursive: true, force: true }); } catch {} }
          failures.push({ name: typeof entry?.name === 'string' ? entry.name.slice(0, 48) : '', provider: ['kiro', 'codex', 'deepseek', 'factory'].includes(entry?.provider) ? entry.provider : '', error: error?.message || '导入失败' });
        }
      }
      try {
        for (const item of created) profileState.put(item);
        for (const item of created) refreshSessionDefaults(item, appSettings.tools);
        if (created.length) save();
      } catch (error) {
        for (const item of created) { profileState.remove(item.id); fs.rmSync(instanceHome(item.id), { recursive: true, force: true }); }
        throw error;
      }
      return actionResult( 201, { imported: created.length, failures });
    }
    if (command === 'create-profile') {
      const data = input;
      if (data.provider && !providers[data.provider]) throw new Error('不支持的 CLI 类型');
      const id = randomUUID().slice(0, 8);
      const cwd = sharedWorkspace;
      fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
      if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return actionResult( 400, { error: '工作目录不存在' });
      const item = { id, settingsSource: data.settings ? 'remembered' : 'global', settings: copySettings(appSettings.tools[data.provider || 'kiro'], data.settings), provider: data.provider || 'kiro', factoryPath: data.factoryPath || 'droid', codexPath: data.codexPath || 'codex', simulation: data.simulation === true, name: String(data.name?.trim() || defaultProfileName(data.provider, instances.values())).slice(0, 48), cwd, kiroPath: data.kiroPath || 'kiro-cli', singboxPath: data.singboxPath || 'sing-box', proxyUri: '', proxyEnabled: true };
      let importResult;
      try {
        if (data.importPath && item.provider === 'deepseek') throw new Error('此提供商请使用 API Key');
        if (data.importPath && !item.simulation) importResult = await importProfile(String(data.importPath), id, item.provider);
        ensureProfile(id);
        if (['deepseek', 'factory'].includes(item.provider) && !item.simulation && !(item.provider === 'factory' && data.importPath)) (item.provider === 'factory' ? saveFactoryCredentials : saveDeepseekCredentials)(instanceHome(id), data.apiKey);
      } catch (error) { fs.rmSync(instanceHome(id), { recursive: true, force: true }); throw error; }
      item.name = uniqueProfileName(item.name, instances.values());
      try { profileState.put(item); save(); } catch (error) { profileState.remove(item.id); fs.rmSync(instanceHome(id), { recursive: true, force: true }); throw error; } return actionResult( 201, { instance: sanitize(item), loginImported: importResult?.loginImported });
    }

  };
}
