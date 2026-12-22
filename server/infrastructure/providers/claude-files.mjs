import { open } from 'node:fs/promises';
import { constants, existsSync, lstatSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

export const nativeSessionIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function readTail(file, limit = 16384) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error('后台任务输出不是普通文件');
    const buffer = Buffer.alloc(Math.min(info.size, limit));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, info.size - buffer.length);
    return buffer.toString('utf8', 0, bytesRead);
  } finally { await handle.close(); }
}

// Claude Code's transcripts, plus the marker Fox writes for each session it completed a turn in.
export function createClaudeFiles({ directory, configDirectory }) {
  function* projectFolders() {
    const projects = path.join(configDirectory, 'projects');
    for (const parent of [directory, configDirectory, projects]) {
      if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error('Claude Code 会话目录路径已改变');
      }
    }
    if (!existsSync(projects)) return;
    for (const project of readdirSync(projects, { withFileTypes: true })) {
      if (project.isDirectory()) yield path.join(projects, project.name);
    }
  }

  function hasNativeTranscript(nativeId) {
    for (const folder of projectFolders()) {
      if (lstatSync(path.join(folder, `${nativeId}.jsonl`), { throwIfNoEntry: false })?.isFile()) return true;
    }
    return false;
  }

  function removeSessionFiles(nativeId) {
    if (!nativeSessionIdPattern.test(nativeId)) return false;
    const marker = path.join(directory, nativeId);
    let found = existsSync(marker);
    for (const folder of projectFolders()) {
      for (const name of [`${nativeId}.jsonl`, nativeId]) {
        const target = path.join(folder, name);
        if (!lstatSync(target, { throwIfNoEntry: false })) continue;
        rmSync(target, { recursive: name === nativeId, force: true });
        found = true;
      }
    }
    rmSync(marker, { force: true });
    return found;
  }

  return { hasNativeTranscript, removeSessionFiles };
}
