import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// Native Windows paths stay native; WSL conversions apply only to Linux.
export function normalizeDirectory(value) {
  let source = String(value || '').trim().replace(/^["']|["']$/g, '').trim().replaceAll('\\', '/');
  if (/[\0\r\n]/.test(source)) throw new Error('目录路径无效');
  if (process.platform === 'win32') return path.resolve(source.replace(/^~(?=\/|$)/, os.homedir()));
  const unc = source.match(/^\/\/wsl(?:\.localhost|\$)\/([^/]+)(?=\/|$)/i);
  if (unc && process.env.WSL_DISTRO_NAME && unc[1].toLowerCase() !== process.env.WSL_DISTRO_NAME.toLowerCase()) throw new Error('请选择当前 WSL 发行版中的目录');
  source = source.replace(/^\/\/wsl(?:\.localhost|\$)\/[^/]+(?=\/|$)/i, '');
  if (/^[a-z]:\//i.test(source)) source = '/mnt/' + source[0].toLowerCase() + source.slice(2);
  if (source.startsWith('//')) throw new Error('暂不支持网络共享目录');
  return path.resolve(source.replace(/^~(?=\/|$)/, os.homedir()));
}

export function ensureWorkspace(directory, { create = false } = {}) {
  if (create) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  return fs.statSync(directory, { throwIfNoEntry: false })?.isDirectory() === true;
}

export function discardEmptyWorkspace(directory) {
  try { fs.rmdirSync(directory); } catch {}
}

export async function referencePathExists(file) {
  try { await fs.promises.stat(file); return true; }
  catch { return false; }
}
