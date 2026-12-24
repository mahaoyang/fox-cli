import fs from 'node:fs';
import path from 'node:path';

export function createLocalEnvComponent({ ROOT }) {
  const id = 'builtin:local-env';
  const directory = path.join(ROOT, 'vendor', 'local-env');
  const skillPath = path.join(directory, 'SKILL.md');
  return {
    extendEnvironment: sharedToolchainEnv,
    id,
    describe() {
      const exists = fs.existsSync(skillPath);
      return {
        id, name: 'local-env', displayName: '本机环境', builtin: true,
        path: directory, skillPath, hasSkill: exists, exists,
        description: '本机公共工具链（ffmpeg、CUDA、uv）与模型目录统一管理规范（WSL/Linux & Windows）',
      };
    },
  };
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

export function sharedToolchainEnv(base, { home }) {
  const realHome = base.FOX_SHARED_HOME || home;
  const sharedBin = base.FOX_SHARED_BIN || path.join(realHome, '.local', 'bin');
  const sharedOpt = base.FOX_SHARED_OPT || path.join(realHome, '.local', 'opt');
  const sharedModels = base.FOX_SHARED_MODELS || path.join(realHome, 'models');
  const pathKey = ('PATH' in base || !('Path' in base)) ? 'PATH' : 'Path';
  const extraPaths = [sharedBin];
  const extras = {
    FOX_SHARED_HOME: realHome,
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
