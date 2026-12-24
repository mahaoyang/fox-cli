import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Account isolation does not need a fake HOME: Kiro CLI keeps its state under KIRO_HOME and
// XDG_DATA_HOME/XDG_CONFIG_HOME, and Codex under CODEX_HOME. Pointing HOME at the account
// directory only hides the real user's toolchain (~/.cargo, ~/.nvm, ~/.gitconfig, ~/.wine, ...)
// from the agent. Where the CLIs honor those variables (Linux/WSL), HOME stays the real user's home.
// macOS (Library/Application Support) and Windows (Known Folders) ignore them, so HOME stays isolated there.
// FOX_HOME_MODE=isolated forces the old behavior.
export function realUserHome() {
  try { return os.userInfo().homedir || os.homedir(); } catch { return os.homedir(); }
}
export function usesRealHome() {
  return process.platform === 'linux' && process.env.FOX_HOME_MODE !== 'isolated';
}
export const agentDirectories = env => [env.APPDATA, env.LOCALAPPDATA, env.KIRO_HOME, env.CODEX_HOME, env.XDG_CONFIG_HOME, env.XDG_DATA_HOME, env.XDG_STATE_HOME];

export function createAgentEnvironment(extensions = []) {
  function systemAgentEnv(base = process.env) {
    const env = { ...base };
    const home = realUserHome();
    for (const component of extensions) {
      try {
        const additions = component.extendEnvironment({ ...base }, { home });
        for (const [key, value] of Object.entries(additions)) {
          // Account paths and proxy policy belong to the host, including when unset.
          if (/^(?:HOME|USERPROFILE|APPDATA|LOCALAPPDATA|KIRO_HOME|CODEX_HOME|XDG_.*_HOME|(?:HTTP|HTTPS|ALL|NO|FTP)_PROXY)$/i.test(key)) continue;
          env[key] = value;
        }
      } catch (error) {
        console.error('组件环境扩展失败', component.id, error?.code || error?.name);
      }
    }
    return env;
  }

  function agentEnv(home, base = process.env) {
    const userHome = usesRealHome() ? realUserHome() : home;
    return {
      ...systemAgentEnv(base),
      HOME: userHome, USERPROFILE: userHome,
      APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
      KIRO_HOME: path.join(home, '.kiro'), CODEX_HOME: path.join(home, '.codex'),
      XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local', 'share'), XDG_STATE_HOME: path.join(home, '.local', 'state'),
    };
  }

  function initializeAgentDirectories(home, base) {
    const env = agentEnv(home, base);
    for (const directory of agentDirectories(env)) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    return env;
  }

  return { agentEnv, systemAgentEnv, initializeAgentDirectories };
}

export const { agentEnv, systemAgentEnv, initializeAgentDirectories } = createAgentEnvironment();

export function executableSearchPath(binary) {
  return path.dirname(binary) + path.delimiter + (process.env.PATH || '');
}
