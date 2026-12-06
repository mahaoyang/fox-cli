import { stripVTControlCharacters } from 'node:util';

// Credentials are staged and only committed after a successful login.
export function createLoginManager({ stageKiroLogin, loginProcesses, acpProcesses, sessions, prepareKiro, applyProxy, assertProxy = () => {}, runtimes, publish, spawn }) {
  function extractUrls(text) {
    const plain = stripVTControlCharacters(text);
    return [...new Set((plain.match(/https?:\/\/[^\s<>"']+/g) || []).map(s => s.replace(/[),.;]+$/, '')))];
  }
  async function startLogin(item, options = {}) {
    if (loginProcesses.has(item.id)) return;
    const args = ['login', '--use-device-flow'];
    if (options.provider === 'google' || options.provider === 'github') throw new Error('当前 Kiro CLI 的设备登录不支持指定 Google/GitHub，请选择 AWS Builder ID 或组织账号');
    if (options.provider === 'organization') {
      if (!options.identityProvider || !options.region) throw new Error('组织登录需要 Start URL 和 AWS Region');
      args.push('--license', 'pro', '--identity-provider', options.identityProvider, '--region', options.region);
    } else args.push('--license', 'free');
    const stage = stageKiroLogin(item.id);
    const { env, cleanup } = stage;
    let p;
    try {
      await applyProxy(item, env);
      await prepareKiro(item, env);
      const binary = await runtimes.resolve('kiro-cli', item.kiroPath);
      assertProxy(item, env);
      p = spawn(binary, args, { cwd: item.cwd, stdio: ['pipe', 'pipe', 'pipe'], env });
    } catch (error) { cleanup(); throw error; }
    let collected = '';
    const onData = chunk => {
      if (loginProcesses.get(item.id) !== p) return;
      collected = (collected + chunk.toString()).slice(-12000);
      const plain = stripVTControlCharacters(collected);
      const urls = extractUrls(plain);
      const code = plain.match(/(?:code|验证码|verification code)\s*[:：]?\s*([A-Z0-9-]{4,12})/i)?.[1];
      publish(item.id, 'login', { text: plain.slice(-4000), urls, code });
    };
    p.stdout.on('data', onData); p.stderr.on('data', onData);
    p.on('error', error => { if (loginProcesses.get(item.id) === p) loginProcesses.delete(item.id); cleanup(); publish(item.id, 'login-exit', { code: -1, text: `无法启动 Kiro CLI：${error.message}` }); });
    p.on('close', code => {
      try {
        if (loginProcesses.get(item.id) !== p) return;
        if (code === 0) {
          stage.commit();
        }
        publish(item.id, 'login-exit', { code, text: stripVTControlCharacters(collected).slice(-1000) });
      } catch (error) { publish(item.id, 'login-exit', { code: -1, text: error.message }); }
      finally {
        cleanup();
        if (loginProcesses.get(item.id) === p) {
          loginProcesses.delete(item.id);
          publish(item.id, 'status', { status: acpProcesses.has(item.id) ? 'running' : 'stopped', loginPending: false, sessionId: sessions.get(item.id) || null });
        }
      }
    });
    loginProcesses.set(item.id, p);
    publish(item.id, 'status', { status: acpProcesses.has(item.id) ? 'running' : 'login', loginPending: true });
  }

  return { startLogin };
}
