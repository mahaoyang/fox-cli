import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { normalizeDirectory } from './paths.mjs';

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

async function exists(file) {
  try { await fs.stat(file); return true; }
  catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return false;
    throw error;
  }
}

// Only traverse the studio layout, never recursively search project contents.
export async function findEpisodePath(source, { channelId, selectedTools, listTools, env = process.env }) {
  const relative = source.replaceAll('\\', '/').replace(/^\.\//, '');
  if (!/^(?:(?:publish|input|data|scenes|tmp|public)(?:\/|$)|(?:project|episode)\.json$)/.test(relative)
      || relative.split('/').includes('..') || !selectedTools.length || !listTools) return null;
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
          matches.push(file);
        }
      }
    }
    if (matches.length > 1) {
      throw Object.assign(new Error('多个视频项目存在该路径'), { candidates: matches.sort() });
    }
    if (matches.length) return matches[0];
  }
  return null;
}
