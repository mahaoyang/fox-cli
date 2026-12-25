import { findTurnPath } from './turn-path.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { normalizeDirectory } from './paths.mjs';
import { absoluteLocalPath, localPath } from '../../../shared/policies/local-paths.js';

// Opens the containing directory, or with openFile the file itself in its default program. Never passes a shell command.
export async function openInFileManager(value, { cwd, hints, sessionHints, resolveMountedPath, openFile = false, platform = process.platform, distro = process.env.WSL_DISTRO_NAME, launch = spawn } = {}) {
  const source = localPath(value);
  if (!source) throw new Error('本地路径无效');
  const absolute = absoluteLocalPath(source);
  let file = normalizeDirectory(absolute ? source : path.resolve(cwd, source));
  let stat;
  try { stat = await fs.promises.stat(file); }
  catch (error) {
    if (!absolute && ['ENOENT', 'ENOTDIR'].includes(error.code)) {
      file = await findTurnPath(source, cwd, hints)
        || await resolveMountedPath?.(source, {
          cwd, hints: [hints, sessionHints].flatMap(list => Array.isArray(list) ? list.slice(0, 32) : []),
        })
        || await findTurnPath(source, cwd, sessionHints);
      if (file) stat = await fs.promises.stat(file);
    }
    if (!stat) throw new Error('本地路径不存在');
  }
  return launchPath(openFile || stat.isDirectory() ? file : path.dirname(file), { platform, distro, launch });
}

// For a path already checked on disk: taken literally, so names with % or # are not decoded as references.
export async function launchPath(opened, { platform = process.platform, distro = process.env.WSL_DISTRO_NAME, launch = spawn } = {}) {
  let target = opened;
  if (distro) {
    const drive = opened.match(/^\/mnt\/([a-z])(?:\/|$)/i);
    target = drive ? `${drive[1].toUpperCase()}:\\${opened.slice(7).replaceAll('/', '\\')}` : `\\\\wsl.localhost\\${distro}${opened.replaceAll('/', '\\')}`;
  }
  const command = distro || platform === 'win32' ? 'explorer.exe' : platform === 'darwin' ? 'open' : 'xdg-open';
  // '--' keeps names beginning with a dash from becoming options on Unix hosts.
  const args = platform === 'darwin' && !distro ? ['--', target] : [target];
  const child = launch(command, args, { stdio: 'ignore', windowsHide: true });
  await new Promise((resolve, reject) => { child.once('error', reject); child.once('spawn', resolve); });
  child.unref();
  return opened;
}
