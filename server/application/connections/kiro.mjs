import { mergeKiroModelCatalog, kiroModelOptions } from '../../../shared/policies/kiro-model-options.js';

// Prepares the Kiro CLI and reads its model list in a separate process.
export function createKiroSupport({ discoverKiroModelTemplate, initializeAgentDirectories, executableSearchPath, resolveSystemBinary, ensureProfile, runtimes, spawn, acpProcesses, conversations, initializations, kiroModels, assertProxy, rpc, publish, rememberModelCatalog }) {
  async function initializeKiroCredentials(item, home) {
    const env = initializeAgentDirectories(home, ensureProfile(item.id));
    await prepareKiro(item, env, true);
  }
  async function prepareKiro(item, env, initialize = false, { signal } = {}) {
    if (signal?.aborted) throw new Error(typeof signal.reason === 'string' ? signal.reason : '已手动断开');
    const binary = item.systemMode ? resolveSystemBinary('kiro-cli', item.kiroPath) : await runtimes.resolve('kiro-cli', item.kiroPath);
    if (signal?.aborted) throw new Error(typeof signal.reason === 'string' ? signal.reason : '已手动断开');
    env.PATH = executableSearchPath(binary);
    if (!initialize && item.kiroPath && item.kiroPath !== 'kiro-cli') return;
    await new Promise((resolve, reject) => {
      const child = spawn(binary, ['settings', 'app.disableAutoupdates', 'true'], { env, stdio: 'ignore' });
      let settled = false;
      const finish = error => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        error ? reject(error) : resolve();
      };
      const onAbort = () => { child.kill('SIGKILL'); finish(new Error(typeof signal.reason === 'string' ? signal.reason : '已手动断开')); };
      signal?.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => { child.kill('SIGKILL'); finish(new Error('关闭 Kiro 自动更新超时')); }, 15000);
      child.on('error', e => finish(e));
      child.on('exit', code => finish(code === 0 ? null : new Error('无法关闭 Kiro 自动更新')));
    });
  }

  async function refreshKiroModels(item, env, processRef) {
    const templateReady = discoverKiroModelTemplate({
      init: initializations.get(item.id), call: (method, params) => rpc(item.id, method, params, 20000),
      isCurrent: () => acpProcesses.get(item.id) === processRef,
    }).catch(error => {
      if (acpProcesses.get(item.id) === processRef) publish(item.id, 'log', { text: `Kiro 思考强度查询失败：${error.message}` });
      return null;
    });
    try {
      const binary = item.systemMode ? resolveSystemBinary('kiro-cli', item.kiroPath) : await runtimes.resolve('kiro-cli', item.kiroPath);
      assertProxy(item, env);
      const result = await new Promise((resolve, reject) => {
        const child = spawn(binary, ['chat', '--list-models', '--format', 'json', '--agent-engine', 'v3'], { cwd: item.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
        let output = '', error = '';
        const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error('模型列表查询超时')); }, 20000);
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', chunk => { output += chunk; });
        child.stderr.on('data', chunk => { error = (error + chunk).slice(-2000); });
        child.once('error', e => { clearTimeout(timer); reject(e); });
        child.once('close', code => { clearTimeout(timer); if (code !== 0) return reject(new Error(error || `模型列表查询失败 (${code})`)); try { resolve(JSON.parse(output)); } catch { reject(new Error('模型列表格式无效')); } });
      });
      if (acpProcesses.get(item.id) !== processRef) return;
      const options = (result.models || []).filter(m => m.model_id).map(m => ({ value: m.model_id, name: m.model_name || m.model_id, isDefault: m.model_id === result.default_model, description: m.description || '', _meta: { kiro: { rateMultiplier: m.rate_multiplier, rateUnit: m.rate_unit } } }));
      const requested = item.settings.model;
      const currentValue = options.some(o => o.value === requested) ? requested : options.some(o => o.value === result.default_model) ? result.default_model : options[0]?.value;
      let catalog = { configOptions: [{ id: 'model', name: '模型', type: 'select', currentValue, options }] };
      catalog = mergeKiroModelCatalog(catalog, await templateReady);
      if (acpProcesses.get(item.id) !== processRef) return;
      const data = kiroModelOptions(catalog, conversations.get(item.id)?.values(), requested, item.settings.reasoningEffort);
      rememberModelCatalog('kiro', data); kiroModels.set(item.id, data); publish(item.id, 'model-options', data);
    } catch (error) { if (acpProcesses.get(item.id) === processRef) publish(item.id, 'log', { text: `Kiro 模型列表查询失败：${error.message}` }); }
  }

  return { initializeKiroCredentials, prepareKiro, refreshKiroModels };
}
