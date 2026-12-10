import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { realUserHome } from '../processes/agent-env.mjs';
import { installedBinary } from '../processes/installed-binary.mjs';

export function systemRuntimeEnvironment() {
  const home = realUserHome();
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  for (const key of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'KIRO_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME']) delete env[key];
  return env;
}

// Replace user-owned standalone files in ~/.local/bin only; package managers and symlinks keep their own updater.
export function inspectStandaloneSystemTarget(name, binary) {
  if (name !== 'sing-box' && name !== 'agy') return null;
  const target = path.resolve(binary);
  const userBin = path.resolve(realUserHome(), '.local', 'bin');
  const stat = fs.lstatSync(target);
  const owned = !process.getuid || stat.uid === process.getuid();
  if (path.dirname(target) === userBin && owned && stat.isFile() && stat.nlink === 1 && fs.realpathSync(target) === target) {
    return { path: target, stat };
  }
  if (name === 'sing-box') throw new Error('此系统 sing-box 请通过原安装方式更新');
  return null;
}

export async function replaceStandaloneSystemBinary(sourceBinary, { path: target, stat }, isInUse) {
  const targetStage = await fs.promises.mkdtemp(path.join(path.dirname(target), '.fox-update-'));
  const temporary = path.join(targetStage, path.basename(target));
  try {
    await fs.promises.copyFile(sourceBinary, temporary);
    await fs.promises.chmod(temporary, stat.mode & 0o777);
    const latest = await fs.promises.lstat(target);
    if (isInUse?.(target) || !latest.isFile() || latest.nlink !== 1
      || latest.dev !== stat.dev || latest.ino !== stat.ino || latest.ctimeMs !== stat.ctimeMs) {
      throw new Error('系统程序正在使用或路径已变化');
    }
    await fs.promises.rename(temporary, target);
  } finally {
    await fs.promises.rm(targetStage, { recursive: true, force: true });
  }
}

export function updateSystemRuntime(name, binary, progress) {
  const real = fs.realpathSync(binary);
  const packageName = name === 'codex' ? '@openai/codex' : name === 'claude' ? '@anthropic-ai/claude-code' : '';
  const packagePath = real.split(path.sep).join('/');
  const packageRoot = packageName && packagePath.split('/node_modules/' + packageName + '/')[0];
  const npmPackage = packageRoot && packageRoot !== packagePath;
  const npm = npmPackage ? installedBinary('npm') : undefined;
  if (npmPackage && !npm) throw new Error('找不到 npm，请用原包管理器更新');
  const file = npm || binary;
  const prefix = process.platform === 'win32' ? packageRoot : path.dirname(packageRoot || '.');
  const args = npm ? ['install', '--global', '--prefix', prefix, packageName + '@latest', '--progress'] : ['update'];
  if (process.platform === 'win32' && !/\.exe$/i.test(file)) {
    throw new Error('该版本由系统包管理器安装，请使用原包管理器更新');
  }
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, {
      cwd: realUserHome(), env: systemRuntimeEnvironment(), timeout: 600000, windowsHide: true, maxBuffer: 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (!error) return resolve();
      const detail = (stderr || stdout).split(/[\r\n]+/).map(line => line.trim()).filter(Boolean).at(-1)?.slice(0, 240);
      reject(new Error(error.killed ? '系统更新超时' : detail || '官方更新命令执行失败，请检查原安装方式'));
    });
    child.stdin.end();
    for (const stream of [child.stdout, child.stderr]) {
      let pending = '';
      stream.on('data', chunk => {
        const lines = (pending + chunk).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split(/[\r\n]+/);
        pending = lines.pop().slice(-1024);
        for (const line of lines) progress(line);
      });
      stream.on('end', () => { if (pending) progress(pending); });
    }
  });
}
