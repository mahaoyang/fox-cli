import fs from 'node:fs';
import path from 'node:path';
import { realUserHome } from './agent-env.mjs';

export function installedBinary(command) {
  const names = process.platform === 'win32'
    ? [command + '.exe', command + '.cmd', command + '.bat']
    : [command];
  const directories = [...(process.env.PATH || '').split(path.delimiter), path.join(realUserHome(), '.local', 'bin')];
  for (const directory of directories.filter(path.isAbsolute)) {
    for (const name of names) {
      const binary = path.join(directory, name);
      try {
        fs.accessSync(binary, fs.constants.X_OK);
        if (fs.statSync(binary).isFile()) return binary;
      } catch {}
    }
  }
}

export function resolveSystemBinary(command, override) {
  if (override && override !== command) return override;
  const found = installedBinary(command);
  if (!found) throw new Error(`未找到本机已安装的 ${command}，请先在系统中安装后再使用本机模式`);
  return found;
}
