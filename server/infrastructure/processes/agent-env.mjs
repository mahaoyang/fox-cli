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
function mergePathEntries(currentPath, extraEntries) {
  const sep = path.delimiter;
  const parts = String(currentPath || '').split(sep).filter(Boolean);
  const norm = p => (process.platform === 'win32' ? p.toLowerCase() : p);
  const seen = new Set(parts.map(norm));
  const additions = [];
  for (const entry of extraEntries) {
    if (!entry) continue;
    const key = norm(entry);
    if (!seen.has(key)) {
      seen.add(key);
      additions.push(entry);
    }
  }
  return additions.length ? [...additions, ...parts].join(sep) : String(currentPath || '');
}

export function sharedToolchainEnv(base = process.env) {
  const realHome = realUserHome();
  const sharedBin = base.FOX_SHARED_BIN || path.join(realHome, '.local', 'bin');
  const sharedOpt = base.FOX_SHARED_OPT || path.join(realHome, '.local', 'opt');
  const sharedModels = base.FOX_SHARED_MODELS || path.join(realHome, 'models');
  const pathKey = ('PATH' in base || !('Path' in base)) ? 'PATH' : 'Path';
  const extraPaths = [sharedBin];
  const extras = {
    FOX_SHARED_HOME: base.FOX_SHARED_HOME || realHome,
    FOX_SHARED_BIN: sharedBin,
    FOX_SHARED_OPT: sharedOpt,
    FOX_SHARED_MODELS: sharedModels,
    UV_CACHE_DIR: base.UV_CACHE_DIR || path.join(realHome, '.cache', 'uv'),
    UV_PYTHON_INSTALL_DIR: base.UV_PYTHON_INSTALL_DIR || path.join(realHome, '.local', 'share', 'uv', 'python'),
    UV_TOOL_DIR: base.UV_TOOL_DIR || path.join(realHome, '.local', 'share', 'uv', 'tools'),
    UV_TOOL_BIN_DIR: base.UV_TOOL_BIN_DIR || sharedBin,
    HF_HOME: base.HF_HOME || path.join(realHome, '.cache', 'huggingface'),
    MODELSCOPE_CACHE: base.MODELSCOPE_CACHE || path.join(realHome, '.cache', 'modelscope'),
    TORCH_HOME: base.TORCH_HOME || path.join(realHome, '.cache', 'torch'),
  };
  if (process.platform === 'linux') {
    const cudaRoot = base.CUDA_HOME || '/usr/local/cuda';
    const cudaBin = path.join(cudaRoot, 'bin');
    if (fs.existsSync(cudaRoot)) {
      extras.CUDA_HOME = cudaRoot;
      if (fs.existsSync(cudaBin)) extraPaths.push(cudaBin);
    }
  }
  extras[pathKey] = mergePathEntries(base[pathKey], extraPaths);
  return extras;
}

export function agentEnv(home, base = process.env) {
  const userHome = usesRealHome() ? realUserHome() : home;
  return {
    ...base,
    ...sharedToolchainEnv(base),
    HOME: userHome, USERPROFILE: userHome,
    APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    KIRO_HOME: path.join(home, '.kiro'), CODEX_HOME: path.join(home, '.codex'),
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local', 'share'), XDG_STATE_HOME: path.join(home, '.local', 'state'),
  };
}
export function systemAgentEnv(base = process.env) {
  return { ...base, ...sharedToolchainEnv(base) };
}
export const agentDirectories = env => [env.APPDATA, env.LOCALAPPDATA, env.KIRO_HOME, env.CODEX_HOME, env.XDG_CONFIG_HOME, env.XDG_DATA_HOME, env.XDG_STATE_HOME];

export function initializeAgentDirectories(home, base) {
  const env = agentEnv(home, base);
  for (const directory of agentDirectories(env)) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  return env;
}

export function executableSearchPath(binary) {
  return path.dirname(binary) + path.delimiter + (process.env.PATH || '');
}
