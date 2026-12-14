import { findTurnPath } from './turn-path.mjs';
import { findEpisodePath } from './episode-path.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { normalizeDirectory } from './paths.mjs';
import { absoluteLocalPath, localPath } from '../../../shared/policies/local-paths.js';

// Always reveal a containing directory; never execute a file or pass a shell command.
export async function openInFileManager(value, { cwd, hints, episode, platform = process.platform, distro = process.env.WSL_DISTRO_NAME, launch = spawn } = {}) {
  const source = localPath(value);
  if (!source) throw new Error('本地路径无效');
  const absolute = absoluteLocalPath(source);
  let file = normalizeDirectory(absolute ? source : path.resolve(cwd, source));
  let stat;
  try { stat = await fs.promises.stat(file); }
  catch (error) {
    if (!absolute && ['ENOENT', 'ENOTDIR'].includes(error.code)) {
      file = await findTurnPath(source, cwd, hints) || (episode && await findEpisodePath(source, episode));
      if (file) stat = await fs.promises.stat(file);
    }
    if (!stat) throw new Error('本地路径不存在');
  }
  const directory = stat.isDirectory() ? file : path.dirname(file);
  let target = directory;
  if (distro) {
    const drive = directory.match(/^\/mnt\/([a-z])(?:\/|$)/i);
    target = drive ? `${drive[1].toUpperCase()}:\\${directory.slice(7).replaceAll('/', '\\')}` : `\\\\wsl.localhost\\${distro}${directory.replaceAll('/', '\\')}`;
  }
  const command = distro || platform === 'win32' ? 'explorer.exe' : platform === 'darwin' ? 'open' : 'xdg-open';
  // '--' keeps names beginning with a dash from becoming options on Unix hosts.
  const args = platform === 'darwin' && !distro ? ['--', target] : [target];
  const child = launch(command, args, { stdio: 'ignore', windowsHide: true });
  await new Promise((resolve, reject) => { child.once('error', reject); child.once('spawn', resolve); });
  child.unref();
  return directory;
}
