import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createCodexAdapter } from '../../infrastructure/providers/codex.mjs';

// Credentials are committed only after a successful managed login. Cancel keeps the old account.
export function createCodexLogin({ spawn, runtimes, ensureProfile, instanceHome, applyProxy, assertProxy = () => {}, loginProcesses, importingProfiles, publish, stopAcpAndWait, connected = () => false }) {
  const attempts = new Map(), starting = new Set();
  async function cancel(id) {
    const attempt = attempts.get(id);
    if (!attempt) return;
    attempt.cancelled = true;
    try { if (attempt.loginId) await attempt.adapter.request('account/login/cancel', { loginId: attempt.loginId }); }
    finally { attempt.adapter?.kill('SIGTERM'); }
  }
  async function start(item) {
    if (starting.has(item.id) || attempts.has(item.id)) throw new Error('已有登录正在进行');
    starting.add(item.id);
    const stageId = 'login-' + randomUUID(), env = ensureProfile(stageId);
    importingProfiles.add(stageId);
    const attempt = { cancelled: false }; attempts.set(item.id, attempt);
    let adapter, done = false;
    const finish = async result => {
      if (done) return; done = true;
      try {
        if (result.success && !attempts.get(item.id)?.cancelled) {
          const auth = path.join(env.CODEX_HOME, 'auth.json');
          if (!fs.existsSync(auth)) throw new Error('Codex 未写入登录凭据，保留旧登录');
          JSON.parse(fs.readFileSync(auth, 'utf8'));
          await stopAcpAndWait(item.id);
          const target = path.join(ensureProfile(item.id).CODEX_HOME, 'auth.json'), temporary = target + '.new';
          fs.copyFileSync(auth, temporary); fs.chmodSync(temporary, 0o600); fs.renameSync(temporary, target);
          publish(item.id, 'login-exit', { code: 0 });
        } else publish(item.id, 'login-exit', { code: 1, cancelled: !!attempts.get(item.id)?.cancelled, text: result.error || '登录未完成，保留旧登录' });
      } catch (error) { publish(item.id, 'login-exit', { code: 1, text: error.message }); }
      finally {
        if (adapter) await new Promise(resolve => { const timer = setTimeout(resolve, 3000); adapter.once('exit', () => { clearTimeout(timer); resolve(); }); adapter.kill('SIGTERM'); });
        loginProcesses.delete(item.id); attempts.delete(item.id);
        importingProfiles.delete(stageId); fs.rmSync(instanceHome(stageId), { recursive: true, force: true });
        publish(item.id, 'status', { status: connected(item.id) ? 'running' : 'stopped', loginPending: false });
      }
    };
    try {
      await applyProxy(item, env);
      const binary = await runtimes.resolve('codex', item.codexPath);
      if (attempt.cancelled) { await finish({}); return; }
      assertProxy(item, env);
      const child = spawn(binary, ['app-server', '--listen', 'stdio://', '-c', 'cli_auth_credentials_store="file"'], { cwd: item.cwd, env, stdio: ['pipe','pipe','pipe'] });
      child.stderr.on('data', () => {});
      adapter = createCodexAdapter(child, { emit: () => {}, permission: () => {}, notification: (method, data) => { if (method === 'account/login/completed') void finish(data); } });
      attempt.adapter = adapter; loginProcesses.set(item.id, adapter);
      adapter.once('exit', () => { if (!done) void finish({ error: '登录进程已退出' }); });
      await adapter.call('initialize');
      const result = await adapter.request('account/login/start', { type: 'chatgptDeviceCode' }, 60000);
      if (done) return;
      attempt.loginId = result.loginId;
      if (attempt.cancelled) { await cancel(item.id); return; }
      publish(item.id, 'login', { urls: [result.verificationUrl], code: result.userCode });
      publish(item.id, 'status', { status: 'login', loginPending: true });
    } catch (error) { await finish({ error: error.message }); throw error; }
    finally { starting.delete(item.id); }
  }
  return { start, cancel };
}
