import fs from 'node:fs';
import path from 'node:path';
import { realUserHome } from './agent-env.mjs';

export function installedBinary(command) {
  const name = process.platform === 'win32' ? command + '.exe' : command;
  const directories = [...(process.env.PATH || '').split(path.delimiter), path.join(realUserHome(), '.local', 'bin')];
  for (const directory of directories.filter(path.isAbsolute)) {
    const binary = path.join(directory, name);
    try {
      fs.accessSync(binary, fs.constants.X_OK);
      if (fs.statSync(binary).isFile()) return binary;
    } catch {}
  }
}
