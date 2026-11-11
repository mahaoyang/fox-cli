import { listAttachments } from '../../infrastructure/files/attachment-library.mjs';
import { saveFactoryCredentials } from '../../infrastructure/providers/factory-credentials.mjs';
import { saveDeepseekCredentials } from '../../infrastructure/providers/deepseek-credentials.mjs';
import { uniqueProfileName } from '../../../shared/policies/names.js';
import { actionResult } from '../result.mjs';
import { copySettings } from '../../domain/creation-settings.mjs';
import { parseProxy } from '../../infrastructure/network/proxy.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export function createAccountProfileActions({ profileState, conversationState, DATA, managedWorkspace, forgetProxyDiagnostics, runner, queueService, instances, closeStreams, loginProcesses, proxyProcesses, importingProfiles, instanceHome, save, lifecycle, runtimeResources, importProfile, conversations, saveConversations, sanitize, kiroModelRefreshes, kiroModels, hasActivePrompt, markDisconnected, publish, stopAcpAndWait, compactWaiters, starts, codexLogin, checkProxyConfig, initializations, diagnostics, proxyDefaults }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
      if (command === 'update') { const data = input;
      if (['deepseek', 'factory'].includes(item.provider) && data.apiKey && !(item.provider === 'factory' && data.importPath)) {
        if (hasActivePrompt(id) || [...compactWaiters.keys()].some(key => key.startsWith(`${id}:`))) return actionResult(409, { error: '请等待任务完成后再修改 API Key' });
        (item.provider === 'factory' ? saveFactoryCredentials : saveDeepseekCredentials)(instanceHome(id), data.apiKey);
        await stopAcpAndWait(id); markDisconnected(id); publish(id, 'status', { status: 'stopped' });
      }
      if (item.provider === 'deepseek' && data.importPath) return actionResult(400, { error: '此提供商请使用 API Key' });
      const nextSettings = data.settings ? copySettings(item.settings, data.settings) : item.settings; let importResult; if (data.importPath) {
        if (hasActivePrompt(id) || [...compactWaiters.keys()].some(key => key.startsWith(`${id}:`))) return actionResult( 409, { error: '请等待回复或压缩完成后再导入' });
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
          if (item.provider === 'factory') fs.rmSync(path.join(instanceHome(id), '.factory', 'fox-credentials.json'), { force: true });
          for (const entry of (item.provider === 'factory' ? ['.factory'] : item.provider === 'codex' ? ['.codex'] : ['.kiro', '.config/kiro', '.local/share/kiro-cli', 'AppData/Local/kiro-cli', 'AppData/Roaming/kiro-cli'])) {
            const src = path.join(instanceHome(stagingId), entry);
            if (fs.existsSync(src)) { fs.mkdirSync(path.dirname(path.join(instanceHome(id), entry)), { recursive: true }); await fs.promises.cp(src, path.join(instanceHome(id), entry), { recursive: true }); }
          }
        } finally { importingProfiles.delete(id); fs.rmSync(instanceHome(stagingId), { recursive: true, force: true }); }
      } if (data.proxyUri) { const outbound = parseProxy(data.proxyUri); await checkProxyConfig(item, outbound); data.proxyUri = JSON.stringify(outbound); } if (data.cwd !== undefined) return actionResult( 400, { error: '请在新建会话时指定工作目录' }); if ((data.proxyUri !== undefined && data.proxyUri !== item.proxyUri) || (data.proxyEnabled !== undefined && Boolean(data.proxyEnabled) !== item.proxyEnabled)) {
        await stopAcpAndWait(id); await stopAcpAndWait(id, loginProcesses); await stopAcpAndWait(id, proxyProcesses);
        markDisconnected(id); publish(id, 'status', { status: 'stopped', loginPending: false });
      }
      item.settings = nextSettings; if (data.settings) item.settingsSource = 'remembered'; item.name = uniqueProfileName(data.name || item.name, instances.values(), id); item.factoryPath = data.factoryPath || item.factoryPath; item.codexPath = data.codexPath || item.codexPath; item.kiroPath = data.kiroPath || item.kiroPath; item.singboxPath = data.singboxPath || item.singboxPath; if (data.proxyUri !== undefined) item.proxyUri = data.proxyUri; if (data.proxyEnabled !== undefined) item.proxyEnabled = Boolean(data.proxyEnabled); save(); return actionResult( 200, { instance: sanitize(item), loginImported: importResult?.loginImported }); }

      if (command === 'delete') return await lifecycle.exclusive(id, async () => {
        const home = instanceHome(id);
        if (fs.existsSync(home) && (fs.lstatSync(home).isSymbolicLink() || fs.realpathSync(home) !== path.resolve(home))) return actionResult( 403, { error: '配置目录路径已改变，禁止删除' });
        await Promise.all([stopAcpAndWait(id), stopAcpAndWait(id, proxyProcesses), stopAcpAndWait(id, loginProcesses)]);
        listAttachments(DATA, [...conversations.values()].flatMap(rows => [...rows.values()]));
        await fs.promises.rm(instanceHome(id), { recursive: true, force: true });
        // Session directories sit in the shared root, so they outlive the home folder; remove the ones nothing else uses.
        const within = (a, b) => { const r = path.relative(path.resolve(a), path.resolve(b)); return r === '' || (!r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r)); };
        for (const entry of conversations.get(id)?.values() || []) {
          if (entry.source === 'imported' || !entry.cwd || !managedWorkspace(entry.cwd)) continue;
          const used = [...conversations].some(([other, rows]) => other !== id && [...rows.values()].some(row => row.cwd && (within(entry.cwd, row.cwd) || within(row.cwd, entry.cwd))));
          if (!used) await fs.promises.rm(entry.cwd, { recursive: true, force: true });
        }
        forgetProxyDiagnostics(id); runtimeResources.forget(id); runner.forget(id); queueService.forget(id); kiroModels.delete(id); kiroModelRefreshes.delete(id);
        lifecycle.forgetProfile(id); profileState.remove(id); conversationState.forget(id); initializations.delete(id); diagnostics.delete(id); proxyDefaults.delete(id); save(); await saveConversations();
        closeStreams(id);
        return actionResult( 200, { ok: true });
      });
  };
}
