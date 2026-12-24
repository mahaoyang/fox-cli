import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { normalizeDirectory } from '../files/paths.mjs';
import { resolveHint } from '../files/turn-path.mjs';

function episodesRoot(env) {
  const root = env.VIDEO_STUDIO_EPISODES_ROOT?.trim() || env.EPISODES_ROOT?.trim();
  return normalizeDirectory(root || path.join(env.VIDEO_STUDIO_HOME?.trim() || os.homedir(), 'episodes'));
}

async function directories(parent) {
  try {
    const entries = await fs.readdir(parent, { withFileTypes: true });
    return entries.filter(entry => entry.isDirectory()).map(entry => path.join(parent, entry.name));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

// The project the session last worked in, from tool paths ordered nearest first.
function recentProject(matches, cwd, hints) {
  for (const hint of hints) {
    const base = hint?.cwd == null ? cwd : resolveHint(hint.cwd, cwd);
    const location = base && (hint?.file ? resolveHint(hint.file, base) : base);
    const found = location && matches.find(({ episode }) => location === episode || location.startsWith(episode + path.sep));
    if (found) return found.file;
  }
}

async function exists(file) {
  try { await fs.stat(file); return true; }
  catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return false;
    throw error;
  }
}

// Only traverse the studio layout, never recursively search project contents.
export async function findEpisodePath(source, { channelId, selectedTools, listTools, env = process.env }, { cwd, hints = [] } = {}) {
  const relative = source.replaceAll('\\', '/').replace(/^\.\//, '');
  if (!relative || relative.startsWith('/') || relative.split('/').includes('..') || !selectedTools.length || !listTools) return null;
  const tools = await listTools(selectedTools);
  if (!tools.some(tool => tool.exists && selectedTools.includes(tool.id)
      && (tool.name === 'video-studio' || path.basename(tool.path || '') === 'video-studio'))) return null;
  const root = episodesRoot(env);
  for (const stage of ['active', 'archive']) {
    const matches = [];
    for (const channel of await directories(path.join(root, stage))) {
      if (channelId && path.basename(channel) !== channelId) continue;
      const groups = stage === 'active' ? [channel] : await directories(channel);
      for (const group of groups) {
        for (const episode of await directories(group)) {
          const file = path.join(episode, relative);
          if (!await exists(file) || !await exists(path.join(episode, 'project.json'))) continue;
          matches.push({ episode, file: path.resolve(file) });
        }
      }
    }
    if (matches.length > 1) {
      const recent = recentProject(matches, cwd, hints);
      if (recent) return recent;
      throw Object.assign(new Error('多个视频项目存在该路径'), { candidates: matches.map(match => match.file).sort() });
    }
    if (matches.length) return matches[0].file;
  }
  return null;
}
