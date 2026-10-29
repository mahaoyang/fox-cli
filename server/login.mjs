import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Credentials are staged and only committed after a successful login.
export function createLoginManager({ loginProcesses, acpProcesses, sessions, instanceHome, prepareKiro, applyProxy, assertProxy = () => {}, runtimes, publish, spawn }) {
  function extractUrls(text) { return [...new Set((text.match(/https?:\/\/[^\s<>"']+/g) || []).map(s => s.replace(/[),.;]+$/, '')))]; }
  async function startLogin(item, options = {}) {
    if (loginProcesses.has(item.id)) return;
    let env;
    const args = ['login', '--use-device-flow'];
    if (options.provider === 'google' || options.provider === 'github') throw new Error('当前 Kiro CLI 的设备登录不支持指定 Google/GitHub，请选择 AWS Builder ID 或组织账号');
    if (options.provider === 'organization') {
      if (!options.identityProvider || !options.region) throw new Error('组织登录需要 Start URL 和 AWS Region');
      args.push('--license', 'pro', '--identity-provider', options.identityProvider, '--region', options.region);
    } else args.push('--license', 'free');
    const home = instanceHome(item.id);
    const stage = fs.mkdtempSync(path.join(home, '.login-'));
    env = { ...process.env, HOME: stage, USERPROFILE: stage, APPDATA: path.join(stage, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(stage, 'AppData', 'Local'), KIRO_HOME: path.join(stage, '.kiro'), XDG_CONFIG_HOME: path.join(stage, '.config'), XDG_DATA_HOME: path.join(stage, '.local/share') };
    for (const dir of [env.APPDATA, env.LOCALAPPDATA, env.KIRO_HOME, env.XDG_CONFIG_HOME, env.XDG_DATA_HOME]) fs.mkdirSync(dir, { recursive: true });
    const cleanup = () => fs.rmSync(stage, { recursive: true, force: true });
    try { await applyProxy(item, env); await prepareKiro(item, env); }
    catch (error) { cleanup(); throw error; }
    const binary = await runtimes.resolve('kiro-cli', item.kiroPath);
    try { assertProxy(item, env); } catch (error) { cleanup(); throw error; }
    const p = spawn(binary, args, { cwd: item.cwd, stdio: ['pipe', 'pipe', 'pipe'], env });
    let collected = '';
    const onData = chunk => {
      if (loginProcesses.get(item.id) !== p) return;
      const text = chunk.toString(); collected = (collected + text).slice(-12000);
      const urls = extractUrls(collected);
      const code = collected.match(/(?:code|验证码|verification code)\s*[:：]?\s*([A-Z0-9-]{4,12})/i)?.[1];
      publish(item.id, 'login', { text: collected.slice(-4000), urls, code });
    };
    p.stdout.on('data', onData); p.stderr.on('data', onData);
    p.on('error', error => { if (loginProcesses.get(item.id) === p) loginProcesses.delete(item.id); cleanup(); publish(item.id, 'login-exit', { code: -1, text: `无法启动 Kiro CLI：${error.message}` }); });
    p.on('close', code => {
      try {
        if (loginProcesses.get(item.id) !== p) return;
        if (code === 0) {
          // Only credentials are replaced; settings and conversations stay intact.
          const candidates = ['.local/share/kiro-cli', 'AppData/Local/kiro-cli', 'AppData/Roaming/kiro-cli'];
          const relative = candidates.find(dir => fs.existsSync(path.join(stage, dir, 'data.sqlite3')));
          if (!relative) throw new Error('未找到登录数据，已保留旧登录');
          const source = new DatabaseSync(path.join(stage, relative, 'data.sqlite3'), { readOnly: true });
          let credentials;
          try { credentials = source.prepare('SELECT key, value FROM auth_kv').all(); } finally { source.close(); }
          if (!credentials.some(row => /token/i.test(row.key) && row.value)) throw new Error('未获得登录凭据，已保留旧登录');
          const targetPath = path.join(home, relative, 'data.sqlite3');
          fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
          const target = new DatabaseSync(targetPath);
          try {
            target.exec('BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS auth_kv (key TEXT PRIMARY KEY, value TEXT); DELETE FROM auth_kv;');
            const insert = target.prepare('INSERT INTO auth_kv (key, value) VALUES (?, ?)');
            for (const row of credentials) insert.run(row.key, row.value);
            target.exec('COMMIT');
          } catch (error) { target.exec('ROLLBACK'); throw error; } finally { target.close(); }
        }
        publish(item.id, 'login-exit', { code, text: collected.slice(-1000) });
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
