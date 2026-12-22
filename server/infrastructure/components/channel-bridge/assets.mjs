import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { openInFileManager } from '../../files/file-manager.mjs';

export function createChannelAssets({ dataDir, homeDir, runBridge }) {
  const assetPathCache = new Map();

  const ASSET_MIME_MAP = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.bmp': 'image/bmp',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.m4a': 'audio/mp4',
    '.flac': 'audio/flac',
    '.aac': 'audio/aac',
    '.md': 'text/markdown; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.yaml': 'text/plain; charset=utf-8',
    '.yml': 'text/plain; charset=utf-8',
    '.py': 'text/plain; charset=utf-8',
    '.sh': 'text/plain; charset=utf-8',
    '.js': 'text/plain; charset=utf-8',
    '.mjs': 'text/plain; charset=utf-8',
    '.ts': 'text/plain; charset=utf-8',
    '.css': 'text/plain; charset=utf-8',
    '.html': 'text/plain; charset=utf-8',
  };

  const ASSET_TREE_IGNORED = new Set(['node_modules', '__pycache__', 'Thumbs.db', 'venv']);
  const visibleAssetName = name => !name.startsWith('.') && !ASSET_TREE_IGNORED.has(name);
  const invalidAssetPath = () => Object.assign(new Error('非法素材路径'), { status: 400 });

  async function resolveAssetTreePath(relPath = '', { create = false, fromBackup = false } = {}) {
    if (typeof relPath !== 'string') throw invalidAssetPath();
    const parts = relPath ? relPath.split('/') : [];
    if (parts.some(part => !part || (!fromBackup && (!visibleAssetName(part) || /[. ]$/.test(part))) || part === '.' || part === '..' || /[\\:\x00]/.test(part))) {
      throw invalidAssetPath();
    }
    let target = path.resolve(dataDir, 'assets');
    // Check each component before descending, including Windows directory junctions.
    for (const part of ['', ...parts]) {
      target = path.join(target, part);
      if (create) await fs.mkdir(target).catch(error => { if (error.code !== 'EEXIST') throw error; });
      const stat = await fs.lstat(target);
      if (stat.isSymbolicLink()) throw invalidAssetPath();
      if (create && !stat.isDirectory()) throw invalidAssetPath();
    }
    return target;
  }

  async function listAssetTree({ scope = '', channel = '', maxDepth = 6 } = {}) {
    await fs.mkdir(dataDir, { recursive: true });
    const assetsDir = await resolveAssetTreePath('', { create: true });
    const safeDepth = Math.max(1, Math.min(8, Number(maxDepth) || 6));
    const stats = { dirCount: 0, fileCount: 0, truncated: false };
    const limit = 2000;
    const atLimit = () => stats.dirCount + stats.fileCount >= limit;

    async function readEntries(target) {
      const entries = await fs.readdir(target, { withFileTypes: true });
      return entries.filter(entry => visibleAssetName(entry.name))
        .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, 'zh-CN'));
    }

    async function scan(dir, depth, exclude = new Set()) {
      const nodes = [];
      for (const entry of await readEntries(dir)) {
        if (exclude.has(entry.name) || entry.isSymbolicLink()) continue;
        if (atLimit()) { stats.truncated = true; break; }
        const fullPath = path.join(dir, entry.name);
        const relPath = path.relative(assetsDir, fullPath).split(path.sep).join('/');
        const stat = await fs.lstat(fullPath).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
        if (stat?.isDirectory()) {
          stats.dirCount++;
          const truncated = depth >= safeDepth;
          stats.truncated ||= truncated;
          nodes.push({ name: entry.name, relPath, type: 'dir', truncated,
            children: truncated ? [] : await scan(fullPath, depth + 1) });
        } else if (stat?.isFile()) {
          stats.fileCount++;
          const ext = path.extname(entry.name).toLowerCase();
          nodes.push({ name: entry.name, relPath, type: 'file', size: stat.size, mtimeMs: stat.mtimeMs,
            ext, mime: ASSET_MIME_MAP[ext] || 'application/octet-stream' });
        }
      }
      return nodes;
    }

    const roots = [];
    async function addRoot(label, relPath, scope, channelId) {
      let exists = false;
      let children = [];
      try {
        const target = await resolveAssetTreePath(relPath);
        exists = (await fs.lstat(target)).isDirectory();
        if (exists) children = await scan(target, 1);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      roots.push({ label, scope, channelId, relPath, exists, children });
    }

    const channelId = channel || (scope.startsWith('channel:') ? scope.slice(8) : '');
    if (channelId && !/^[A-Za-z0-9_-]+$/.test(channelId)) throw invalidAssetPath();
    if (scope === 'shared') {
      await addRoot('共享目录', 'shared', 'shared');
    } else if (channelId) {
      await addRoot(`频道目录 (${channelId})`, `channels/${channelId}`, `channel:${channelId}`, channelId);
    } else {
      await addRoot('共享目录', 'shared', 'shared');
      let channelEntries = [];
      try {
        channelEntries = await readEntries(await resolveAssetTreePath('channels'));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      for (const entry of channelEntries) {
        if (!entry.isDirectory() || !/^[A-Za-z0-9_-]+$/.test(entry.name)) continue;
        if (atLimit() || roots.length >= limit) { stats.truncated = true; break; }
        await addRoot(`频道目录 (${entry.name})`, `channels/${entry.name}`, `channel:${entry.name}`, entry.name);
      }
      const children = await scan(assetsDir, 1, new Set(['shared', 'channels']));
      if (children.length) roots.push({ label: '其他素材目录', scope: 'other', relPath: '', exists: true, children });
    }
    return { ok: true, assetsDir, roots, ...stats };
  }

  async function getAssetTreeFile(relPath) {
    let target, stat;
    try {
      target = await resolveAssetTreePath(relPath);
      stat = await fs.lstat(target);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      throw Object.assign(new Error('文件不存在'), { status: 404 });
    }
    if (!stat.isFile()) throw Object.assign(new Error('目标不是文件'), { status: 400 });
    const ext = path.extname(target).toLowerCase();
    const mime = ASSET_MIME_MAP[ext] || 'application/octet-stream';
    return { filePath: target, size: stat.size, mime };
  }

  async function listAssets({ channel = '', category = '', scope = '', tag = '', noShared = false, resolveOverrides = false } = {}) {
    const args = ['asset', 'list'];
    if (channel) args.push('--channel', String(channel));
    if (category) args.push('--category', String(category));
    if (scope) args.push('--scope', String(scope));
    if (tag) args.push('--tag', String(tag));
    if (noShared) args.push('--no-shared');
    if (resolveOverrides) args.push('--resolve-overrides');
    const res = await runBridge(args, { timeout: 30000 });
    if (Array.isArray(res?.assets)) {
      for (const a of res.assets) {
        if (a?.id && a?.path) assetPathCache.set(String(a.id), String(a.path));
      }
    }
    return res;
  }

  async function getAssetFile(assetId) {
    const aid = String(assetId || '').trim();
    if (!aid) throw Object.assign(new Error('缺少素材 ID'), { status: 400 });
    let filePath = assetPathCache.get(aid);
    if (!filePath) {
      await listAssets({});
      filePath = assetPathCache.get(aid);
    }
    if (!filePath) throw Object.assign(new Error('素材不存在'), { status: 404 });
    let stat;
    try {
      stat = await fs.stat(filePath);
    } catch {
      throw Object.assign(new Error('素材文件不存在'), { status: 404 });
    }
    if (!stat.isFile()) throw Object.assign(new Error('素材路径不是文件'), { status: 404 });
    const ext = path.extname(filePath).toLowerCase();
    const mime = ASSET_MIME_MAP[ext] || 'application/octet-stream';
    return { filePath, size: stat.size, mime };
  }

  async function addAsset({ path: assetPath, name = '', category = 'auto', scope = 'shared', channel = '', roleKey = '', tags = '', notes = '', copy = true, autoClassify = false } = {}) {
    const p = String(assetPath || '').trim();
    if (!p) throw Object.assign(new Error('请输入素材路径'), { status: 400 });
    const cat = String(category || 'auto').trim() || 'auto';
    const args = ['asset', 'add', '--path', p, '--category', cat];
    if (autoClassify || cat === 'auto') args.push('--auto-classify');
    if (String(name || '').trim()) args.push('--name', String(name).trim());
    if (String(channel || '').trim()) args.push('--channel', String(channel).trim());
    else if (String(scope || '').trim()) args.push('--scope', String(scope).trim());
    if (String(roleKey || '').trim()) args.push('--role-key', String(roleKey).trim());
    if (String(tags || '').trim()) args.push('--tags', String(tags).trim());
    if (String(notes || '').trim()) args.push('--notes', String(notes).trim());
    if (copy) args.push('--copy');
    return await runBridge(args, { timeout: 60000 });
  }

  async function importUploadedAsset({ fileName = 'asset.bin', buffer, category = 'auto', scope = 'shared', channel = '', roleKey = '', notes = '' } = {}) {
    if (!buffer || !buffer.length) throw Object.assign(new Error('上传文件内容为空'), { status: 400 });
    const safeName = path.basename(String(fileName || 'asset.bin')).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') || 'asset.bin';
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-cb-asset-'));
    const tmpFile = path.join(tmpDir, safeName);
    try {
      await fs.writeFile(tmpFile, buffer);
      return await addAsset({
        path: tmpFile,
        name: safeName,
        category: category || 'auto',
        scope,
        channel,
        roleKey,
        notes,
        copy: true,
        autoClassify: !category || category === 'auto',
      });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function updateAsset(assetId, { category, name, scope, channel, roleKey, notes } = {}) {
    const aid = String(assetId || '').trim();
    if (!aid) throw Object.assign(new Error('缺少素材 ID'), { status: 400 });
    const args = ['asset', 'update', aid];
    if (category !== undefined && String(category).trim()) args.push('--category', String(category).trim());
    if (name !== undefined && String(name).trim()) args.push('--name', String(name).trim());
    if (channel !== undefined && String(channel).trim()) args.push('--channel', String(channel).trim());
    else if (scope !== undefined && String(scope).trim()) args.push('--scope', String(scope).trim());
    if (roleKey !== undefined) args.push('--role-key', String(roleKey).trim());
    if (notes !== undefined) args.push('--notes', String(notes).trim());
    return await runBridge(args, { timeout: 30000 });
  }

  async function deleteAsset(assetId, { deleteFile = true } = {}) {
    const aid = String(assetId || '').trim();
    if (!aid) throw Object.assign(new Error('缺少素材 ID'), { status: 400 });
    const args = ['asset', 'delete', aid];
    if (deleteFile) args.push('--delete-file');
    return await runBridge(args, { timeout: 30000 });
  }

  async function openAssetsDir(relPath = '') {
    await fs.mkdir(dataDir, { recursive: true });
    const target = await resolveAssetTreePath(relPath, { create: true });
    await openInFileManager(target, { cwd: homeDir });
    return { ok: true, path: target };
  }

  return { resolveAssetTreePath, invalidAssetPath, api: {
    listAssets,
    getAssetFile,
    listAssetTree,
    getAssetTreeFile,
    addAsset,
    importUploadedAsset,
    updateAsset,
    deleteAsset,
    openAssetsDir,
  } };
}
