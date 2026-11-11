import appInfo from '../../../shared/app-info.cjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createProfileStore } from '../files/profiles.mjs';
import { createJsonLines } from '../rpc/json-lines.mjs';

// Anonymous by default; an explicit profile is copied into a disposable snapshot.
// Neither mode sends generation requests.
export async function probeRuntime(name, binary, { profileHome } = {}) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-runtime-probe-'));
  let child, exited;
  const started = Date.now();
  try {
    const codex = name === 'codex';
    if (!codex && name !== 'kiro-cli' && name !== 'droid') throw new Error('Unsupported runtime probe');
    if (profileHome) {
      const store = createProfileStore(home, new Set());
      await store.importProfile(profileHome, 'probe', codex ? 'codex' : name === 'droid' ? 'factory' : 'kiro');
    }
    const accountHome = profileHome ? path.join(home, 'profiles', 'probe') : home;
    const env = { ...process.env, HOME: accountHome, USERPROFILE: accountHome, CODEX_HOME: path.join(accountHome, '.codex'), KIRO_HOME: path.join(accountHome, '.kiro'), XDG_CONFIG_HOME: path.join(accountHome, '.config'), XDG_DATA_HOME: path.join(accountHome, '.local', 'share'), XDG_STATE_HOME: home, XDG_CACHE_HOME: home, APPDATA: path.join(accountHome, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(accountHome, 'AppData', 'Local'), PATH: path.dirname(binary) + path.delimiter + (process.env.PATH || '') };
    for (const key of Object.keys(env)) if (/TOKEN|API_KEY|SECRET|AWS_ACCESS|AWS_PROFILE|AWS_SHARED|AWS_CONFIG/i.test(key)) delete env[key];
    await fs.mkdir(env.CODEX_HOME, { recursive: true });
    await fs.mkdir(env.KIRO_HOME, { recursive: true });
    child = spawn(binary, codex ? ['app-server', '--listen', 'stdio://'] : name === 'droid' ? ['exec', '--output-format', 'acp'] : ['acp', '--agent-engine=v3'], { env, cwd: home, stdio: ['pipe', 'pipe', 'pipe'] });
    exited = once(child, 'exit').catch(() => {});
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    const wire = createJsonLines(child, message => {
      if (message.id != null && message.method) wire.reject(message.id, 'Unavailable in isolated upgrade probe');
    }, { jsonrpc: !codex });
    let result;
    try { result = await wire.request('initialize', codex
      ? { clientInfo: { name: 'fox_upgrade_probe', version: appInfo.version }, capabilities: { experimentalApi: false } }
      : { protocolVersion: 1, clientInfo: { name: 'fox_upgrade_probe', version: appInfo.version }, clientCapabilities: {} }, 20000).catch(error => { throw new Error(`${name} handshake: ${error.message}\n${stderr}`); });
    } catch (error) {
      if (profileHome || codex || !/not logged in|please log in/i.test(error.message)) throw error;
      const { stdout } = await promisify(execFile)(binary, ['acp', '--agent-engine=v3', '--help'], { env, cwd: home, timeout: 15000 });
      if (!stdout.includes('agent-engine')) throw new Error('Kiro ACP command unavailable');
      return { name, mode: profileHome ? 'account' : 'anonymous', milliseconds: Date.now() - started, protocol: 'ACP', status: 'auth-required', handshake: false, command: 'passed' };
    }
    if (codex) {
      if (!result.userAgent) throw new Error('Codex initialize response missing userAgent');
      wire.notify('initialized');
      const config = await wire.request('config/read', { includeLayers: false }, 10000);
      if (!config.config || typeof config.config !== 'object') throw new Error('Invalid Codex config response');
    } else if (result.protocolVersion !== 1 || !result.agentCapabilities) throw new Error('Unsupported ACP initialize response');
    return { name, mode: profileHome ? 'account' : 'anonymous', milliseconds: Date.now() - started, protocol: codex ? 'App Server' : 'ACP', status: 'passed', handshake: true, result };
  } finally {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
      try { await exited; } finally { clearTimeout(timer); }
    }
    await fs.rm(home, { recursive: true, force: true });
  }
}
