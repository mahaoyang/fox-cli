import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const IS_WIN = process.platform === 'win32';

function venvBin(venvDir, name) {
  return IS_WIN
    ? path.join(venvDir, 'Scripts', `${name}.exe`)
    : path.join(venvDir, 'bin', name);
}

export async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function findCommand(candidates) {
  for (const cmd of candidates) {
    try {
      await execFileAsync(cmd, ['--version'], { timeout: 5000 });
      return cmd;
    } catch {
      // try next
    }
  }
  return null;
}

// Installs a bundled wheel into the tool's own virtual environment, and again whenever the wheel changes.
export function createWheelRuntime({ wheelDir, venvDir, command, pipArgs }) {
  const binary = venvBin(venvDir, command);
  const stampPath = path.join(venvDir, '.installed-wheel');
  let pending = null;

  async function findWheel() {
    if (!(await exists(wheelDir))) return null;
    const wheels = (await fs.readdir(wheelDir)).filter(f => f.endsWith('.whl'))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    const name = wheels.at(-1);
    if (!name) return null;
    const fullPath = path.join(wheelDir, name);
    const digest = createHash('sha256').update(await fs.readFile(fullPath)).digest('hex');
    return { name, fullPath, stamp: `${name}:sha256:${digest}` };
  }

  async function install(wheel) {
    await fs.mkdir(path.dirname(venvDir), { recursive: true });
    const python = venvBin(venvDir, 'python');
    const args = [...pipArgs, '--force-reinstall', wheel.fullPath];
    const uv = await findCommand(['uv']);
    if (uv) {
      if (!(await exists(python))) await execFileAsync(uv, ['venv', venvDir], { timeout: 60000 });
      await execFileAsync(uv, ['pip', 'install', '--python', python, ...args], { timeout: 120000 });
    } else {
      const system = await findCommand(IS_WIN ? ['python', 'py'] : ['python3', 'python']);
      if (!system) throw Object.assign(new Error(`未检测到 Python 3 或 uv，无法初始化 ${command}`), { status: 500 });
      if (!(await exists(python))) await execFileAsync(system, ['-m', 'venv', venvDir], { timeout: 60000 });
      // --index-strategy only exists in uv.
      const pip = args.filter((arg, index) => arg !== '--index-strategy' && args[index - 1] !== '--index-strategy');
      await execFileAsync(python, ['-m', 'pip', 'install', ...pip], { timeout: 120000 });
    }
    await fs.writeFile(stampPath, wheel.stamp, 'utf8');
    return binary;
  }

  async function ensureInstalled() {
    const wheel = await findWheel();
    if (!wheel) throw Object.assign(new Error(`未找到内置的 ${command} 安装包 (.whl)`), { status: 500 });
    if (await exists(binary)) {
      const stamp = await fs.readFile(stampPath, 'utf8').catch(() => '');
      if (stamp.trim() === wheel.stamp) return binary;
    }
    pending ??= install(wheel).finally(() => { pending = null; });
    return pending;
  }

  return { binary, findWheel, ensureInstalled, installed: () => exists(binary) };
}
