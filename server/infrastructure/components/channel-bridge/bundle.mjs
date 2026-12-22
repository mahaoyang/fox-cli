import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { prepareStoredZip, readZip, openZipFile } from '../../files/zip.mjs';
import { exists } from '../shared/python-venv.mjs';

const IS_WIN = process.platform === 'win32';

export function createChannelBundleService({
  dataDir,
  ensureDirs,
  readAllPlatformKeys,
  writeAllPlatformKeys,
  syncActiveYoutubeFiles,
  readChannelMeta,
  updateChannelMeta,
  stopChannelProxy,
  runBridge,
  readChannelToken,
  writeChannelToken,
  addChannel,
  avatarPath,
  clearAvatarAttempt,
  refreshMissingAvatar,
  resolveAssetTreePath,
  invalidAssetPath,
}) {
  async function collectAssetFiles(rootDir, baseDir = rootDir, list = []) {
    let entries;
    try {
      entries = await fs.readdir(rootDir, { withFileTypes: true });
    } catch {
      return list;
    }
    for (const entry of entries) {
      if (entry.name === '.' || entry.name === '..') continue;
      const full = path.join(rootDir, entry.name);
      if (entry.isDirectory()) {
        await collectAssetFiles(full, baseDir, list);
      } else if (entry.isFile()) {
        const rel = path.relative(baseDir, full).split(path.sep).join('/');
        list.push({ rel, full });
      }
    }
    return list;
  }

  async function exportChannelBundle({ channelIds } = {}) {
    await ensureDirs();
    const filterSet = Array.isArray(channelIds)
      ? new Set(channelIds.map(id => String(id || '').trim()).filter(Boolean))
      : null;
    const platformKeys = await readAllPlatformKeys();
    const channelMeta = await readChannelMeta();
    const rawChannels = await runBridge(['channel', 'list']) || [];
    const channels = [];
    const tokens = {};
    for (const ch of rawChannels) {
      const id = String(ch.channel_id || ch.id || '').trim();
      if (!id || ch.status === 'archived') continue;
      if (filterSet && !filterSet.has(id)) continue;
      const platform = ch.platform || 'youtube';
      channels.push({
        channel_id: id,
        name: ch.name || id,
        youtube_channel_id: ch.youtube_channel_id || '',
        language: ch.language || 'zh',
        tone: ch.tone_guide || ch.tone || '',
        platform,
      });
      const token = await readChannelToken(id, platform);
      if (token) tokens[id] = token;
    }
    const exportedMeta = {};
    for (const ch of channels) {
      if (channelMeta[ch.channel_id]) exportedMeta[ch.channel_id] = channelMeta[ch.channel_id];
    }
    const manifest = {
      schema_version: 1,
      type: 'fox-channel-bundle',
      exported_at: new Date().toISOString(),
      platformKeys,
      channels,
      channelMeta: exportedMeta,
      tokens,
    };
    const zipEntries = [
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8') },
    ];
    for (const ch of channels) {
      const avFile = avatarPath(ch.channel_id);
      if (avFile && await exists(avFile)) {
        try {
          zipEntries.push({ name: `avatars/${ch.channel_id}`, filePath: avFile });
        } catch {}
      }
    }
    const assetsRoot = path.join(dataDir, 'assets');
    const assetFiles = await collectAssetFiles(assetsRoot);
    for (const file of assetFiles) {
      if (filterSet) {
        const m = String(file.rel || '').replace(/\\/g, '/').match(/^channels\/([^/]+)\//);
        if (m && !filterSet.has(m[1])) continue;
      }
      zipEntries.push({ name: `assets/${file.rel}`, filePath: file.full });
    }
    return prepareStoredZip(zipEntries);
  }

  async function importChannelBundle({ buffer, filePath, dryRun = false, decisions = {} } = {}) {
    let zipReader = null;
    let zipEntries;
    const maxManifestBytes = 20 * 1024 * 1024;
    if (filePath) {
      try {
        zipReader = await openZipFile(filePath);
        zipEntries = zipReader.entries;
      } catch (err) {
        throw Object.assign(new Error(err.message || '无法解析 ZIP 备份文件'), { status: 400 });
      }
    } else {
      if (!buffer || !Buffer.isBuffer(buffer) || buffer.length < 22) {
        throw Object.assign(new Error('请提供有效的 .zip 频道全量备份文件'), { status: 400 });
      }
      try {
        zipEntries = readZip(buffer);
      } catch (err) {
        throw Object.assign(new Error(err.message || '无法解析 ZIP 备份文件'), { status: 400 });
      }
    }
    try {
      const manifestEntry = zipEntries.find(e => e.name === 'manifest.json');
      if (!manifestEntry) {
        throw Object.assign(new Error('ZIP 备份缺少 manifest.json'), { status: 400 });
      }
      let manifestBuf;
      try {
        manifestBuf = zipReader ? await zipReader.readEntry(manifestEntry, maxManifestBytes) : manifestEntry.data;
        if (manifestBuf.length > maxManifestBytes) throw new Error('备份清单过大');
      } catch (err) {
        throw Object.assign(new Error(err.message || '无法读取 manifest.json'), { status: 400 });
      }
      let bundle;
      try {
        bundle = JSON.parse(manifestBuf.toString('utf8'));
      } catch {
        throw Object.assign(new Error('ZIP 备份中的 manifest.json 格式无效'), { status: 400 });
      }
      if (!bundle || typeof bundle !== 'object' || bundle.type !== 'fox-channel-bundle') {
        throw Object.assign(new Error('无效的频道全量备份文件（缺少 fox-channel-bundle 标识）'), { status: 400 });
      }
      await ensureDirs();
      const incomingKeys = Array.isArray(bundle.platformKeys) ? bundle.platformKeys : [];
      const incomingChannels = Array.isArray(bundle.channels) ? bundle.channels : [];
      const incomingIds = new Set();
      for (const ch of incomingChannels) {
        const id = typeof ch?.channel_id === 'string' ? ch.channel_id.trim() : '';
        if (!/^[A-Za-z0-9_-]+$/.test(id) || incomingIds.has(id) || (ch.platform && ch.platform !== 'youtube')) {
          throw Object.assign(new Error('备份含有无效或重复的频道标识'), { status: 400 });
        }
        incomingIds.add(id);
      }
      const incomingMeta = bundle.channelMeta && typeof bundle.channelMeta === 'object' ? bundle.channelMeta : {};
      const incomingTokens = bundle.tokens && typeof bundle.tokens === 'object' ? bundle.tokens : {};
      const assetPaths = new Set();
      const incomingAssets = zipEntries
        .filter(entry => entry.name.startsWith('assets/') && entry.name.length > 'assets/'.length)
        .map(entry => {
          const parts = entry.name.slice('assets/'.length).split('/');
          const normalized = IS_WIN ? parts.map(part => part.replace(/[. ]+$/, '')) : parts;
          if (normalized.some(part => !part || part === '.' || part === '..' || /[:\x00-\x1f]/.test(part)
              || (IS_WIN && /[<>"|?*]/.test(part)))) {
            throw Object.assign(new Error('备份含有无效的素材路径'), { status: 400 });
          }
          const rel = normalized.join('/');
          const key = IS_WIN ? rel.toLowerCase() : rel;
          if (assetPaths.has(key)) throw Object.assign(new Error('备份中的素材路径发生冲突'), { status: 400 });
          assetPaths.add(key);
          return { rel, entry, data: entry.data };
        });
      const incomingAvatars = new Map();
      for (const e of zipEntries) {
        if (e.name.startsWith('avatars/') && e.name.length > 'avatars/'.length) {
          const avId = e.name.slice('avatars/'.length).trim();
          if (/^[A-Za-z0-9_-]+$/.test(avId)) incomingAvatars.set(avId, e);
        }
      }
      const assetsRoot = path.join(dataDir, 'assets');
      const existingKeys = await readAllPlatformKeys();
      const existingChannels = await runBridge(['channel', 'list']) || [];
      const existingChannelMap = new Map(existingChannels.map(ch => [String(ch.channel_id || ch.id || '').trim(), ch]));

      const findMatchingKeyIndex = (keys, item) => keys.findIndex(k =>
        (item.id && k.id === item.id)
        || (k.platform === (item.platform || 'youtube') && k.kind === (item.kind || 'api_key') && k.name === (item.name || ''))
      );

      const conflicts = [];
      for (const item of incomingKeys) {
        if (!item || typeof item !== 'object' || !item.value) continue;
        const idx = findMatchingKeyIndex(existingKeys, item);
        if (idx >= 0) {
          const keyId = item.id || `${item.platform || 'youtube'}:${item.kind || 'api_key'}:${item.name || ''}`;
          conflicts.push({
            scope: 'key',
            id: keyId,
            label: `平台 Key「${item.name || existingKeys[idx].name || keyId}」(${item.platform || 'youtube'})`,
          });
        }
      }

      // Count assets per channel so channel-level conflicts summarize their assets without per-file prompts.
      const channelAssetCounts = new Map();
      const sharedConflictAssets = [];
      const parseChannelAssetRel = (rel) => {
        const m = rel.match(/^channels\/([^/]+)\/(.+)$/);
        return m ? { channelId: m[1], subRel: m[2] } : null;
      };
      for (const asset of incomingAssets) {
        const parsed = parseChannelAssetRel(asset.rel);
        if (parsed) {
          channelAssetCounts.set(parsed.channelId, (channelAssetCounts.get(parsed.channelId) || 0) + 1);
          continue;
        }
        const target = path.resolve(assetsRoot, asset.rel);
        if (!target.startsWith(path.resolve(assetsRoot) + path.sep)) continue;
        if (await exists(target)) sharedConflictAssets.push(asset.rel);
      }

      for (const ch of incomingChannels) {
        const id = String(ch?.channel_id || '').trim();
        if (!id) continue;
        if (existingChannelMap.has(id)) {
          const cur = existingChannelMap.get(id);
          const assetCount = channelAssetCounts.get(id) || 0;
          const assetHint = assetCount ? ` · 含 ${assetCount} 个素材` : '';
          conflicts.push({
            scope: 'channel',
            id,
            label: `频道「${ch.name || cur.name || id}」(${id}${assetHint})`,
          });
        }
      }
      if (sharedConflictAssets.length) {
        conflicts.push({
          scope: 'shared_assets',
          id: 'shared',
          label: `全局共享素材（${sharedConflictAssets.length} 个已有文件）`,
        });
      }

      if (dryRun) {
        return { dryRun: true, conflicts, counts: { keys: incomingKeys.length, channels: incomingChannels.length, assets: incomingAssets.length } };
      }

      const keyDecisions = decisions?.keys || {};
      const channelDecisions = decisions?.channels || {};
      const assetDecisions = decisions?.assets || {};
      const sharedDecision = decisions?.sharedAssets || assetDecisions.shared || 'skip';
      let keysAdded = 0, keysOverwritten = 0, keysRenamed = 0, keysSkipped = 0;
      let channelsAdded = 0, channelsOverwritten = 0, channelsRenamed = 0, channelsSkipped = 0;
      let assetsAdded = 0, assetsOverwritten = 0, assetsRenamed = 0, assetsSkipped = 0;

      const nextKeys = [...existingKeys];
      for (const item of incomingKeys) {
        if (!item || typeof item !== 'object' || !item.value) continue;
        const keyId = item.id || `${item.platform || 'youtube'}:${item.kind || 'api_key'}:${item.name || ''}`;
        const idx = findMatchingKeyIndex(nextKeys, item);
        if (idx >= 0) {
          const action = keyDecisions[keyId] || 'skip';
          if (action === 'overwrite') {
            nextKeys[idx] = { ...nextKeys[idx], ...item, id: nextKeys[idx].id };
            keysOverwritten++;
          } else if (action === 'rename') {
            const baseName = item.name || nextKeys[idx].name || item.platform || 'Key';
            nextKeys.push({ ...item, id: randomUUID(), name: `${baseName} (导入)`, active: false });
            keysRenamed++;
          } else {
            keysSkipped++;
            continue;
          }
        } else {
          nextKeys.push({ ...item, id: item.id || randomUUID() });
          keysAdded++;
        }
      }
      if (keysAdded || keysOverwritten || keysRenamed) {
        await writeAllPlatformKeys(nextKeys);
        await syncActiveYoutubeFiles(nextKeys);
      }

      const usedChannelIds = new Set([
        ...existingChannelMap.keys(),
        ...incomingIds,
        ...await fs.readdir(path.join(assetsRoot, 'channels')).catch(error => {
          if (error.code === 'ENOENT') return [];
          throw error;
        }),
      ]);
      const allocRenamedChannelId = (baseId) => {
        let n = 2;
        let candidate = `${baseId}_${n}`;
        while (usedChannelIds.has(candidate)) { n++; candidate = `${baseId}_${n}`; }
        usedChannelIds.add(candidate);
        return candidate;
      };
      const channelTargetIdMap = new Map();
      const channelActionMap = new Map();

      const metaUpdates = Object.create(null);
      const missingAvatars = [];
      for (const ch of incomingChannels) {
        const id = String(ch?.channel_id || '').trim();
        if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) continue;
        const existsLocally = existingChannelMap.has(id);
        let targetId = id;
        const action = existsLocally ? channelDecisions[id] || 'skip' : 'add';
        if (existsLocally && action !== 'overwrite' && action !== 'rename') {
          channelActionMap.set(id, 'skip');
          channelsSkipped++;
          continue;
        }
        channelActionMap.set(id, action);
        if (action === 'rename') targetId = allocRenamedChannelId(id);
        const name = String(ch.name || id);
        await addChannel({
          channelId: targetId,
          name: action === 'rename' ? `${name} (导入)` : name,
          language: String(ch.language || 'zh'),
          ytChannelId: String(ch.youtube_channel_id || ''),
          tone: String(ch.tone || ''),
        });
        if (action === 'overwrite') channelsOverwritten++;
        else if (action === 'rename') channelsRenamed++;
        else channelsAdded++;
        channelTargetIdMap.set(id, targetId);
        if (Object.hasOwn(incomingMeta, id)) metaUpdates[targetId] = incomingMeta[id];
        if (Object.hasOwn(incomingTokens, id)) await writeChannelToken(targetId, incomingTokens[id]);
        const avEntry = incomingAvatars.get(id);
        const avTarget = avatarPath(targetId);
        if (avEntry && avTarget && (avEntry.uncompressedSize ?? avEntry.data.length) <= 1024 * 1024) {
          await fs.mkdir(path.dirname(avTarget), { recursive: true });
          if (zipReader) {
            await zipReader.extractEntryToFile(avEntry, avTarget);
          } else {
            await fs.writeFile(avTarget, avEntry.data);
          }
          clearAvatarAttempt(targetId);
        } else if (avTarget && incomingTokens[id] && !(await exists(avTarget))) {
          missingAvatars.push(targetId);
        }
      }

      if (Object.keys(metaUpdates).length) {
        await updateChannelMeta(meta => {
          for (const [id, value] of Object.entries(metaUpdates)) {
            meta[id] = value;
            stopChannelProxy(id);
          }
        });
      }

      for (const id of missingAvatars) refreshMissingAvatar(id);

      const allocRenamedFile = async (filePath) => {
        const parsed = path.parse(filePath);
        let n = 1;
        let candidate = path.join(parsed.dir, `${parsed.name}_import${parsed.ext}`);
        while (await exists(candidate)) {
          n++;
          candidate = path.join(parsed.dir, `${parsed.name}_import_${n}${parsed.ext}`);
        }
        return candidate;
      };

      for (const asset of incomingAssets) {
        const parsed = parseChannelAssetRel(asset.rel);
        let rel = asset.rel;
        let mode = 'add';
        if (parsed) {
          const chAction = channelActionMap.get(parsed.channelId);
          if (chAction === 'skip') { assetsSkipped++; continue; }
          if (chAction === 'rename') {
            const newId = channelTargetIdMap.get(parsed.channelId) || parsed.channelId;
            rel = `channels/${newId}/${parsed.subRel}`;
            mode = 'rename';
          } else if (chAction === 'overwrite') {
            mode = 'overwrite';
          }
        } else {
          mode = sharedDecision;
        }
        let target = path.resolve(assetsRoot, rel);
        if (!target.startsWith(path.resolve(assetsRoot) + path.sep)) continue;
        const existsLocally = await exists(target);
        if (existsLocally) {
          if (mode === 'overwrite') {
            assetsOverwritten++;
          } else if (mode === 'rename') {
            target = await allocRenamedFile(target);
            assetsRenamed++;
          } else {
            assetsSkipped++;
            continue;
          }
        } else {
          assetsAdded++;
        }
        await resolveAssetTreePath(path.relative(assetsRoot, path.dirname(target)).split(path.sep).join('/'), { create: true, fromBackup: true });
        if (zipReader) {
          await zipReader.extractEntryToFile(asset.entry, target);
        } else {
          const stat = await fs.lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; });
          if (stat?.isSymbolicLink()) throw invalidAssetPath();
          await fs.writeFile(target, asset.data);
        }
      }

      return {
        ok: true,
        summary: {
          keysAdded, keysOverwritten, keysRenamed, keysSkipped,
          channelsAdded, channelsOverwritten, channelsRenamed, channelsSkipped,
          assetsAdded, assetsOverwritten, assetsRenamed, assetsSkipped,
        },
      };
    } finally {
      if (zipReader) await zipReader.close().catch(() => {});
    }
  }

  // Apply backups in order so overlapping requests cannot use the same snapshot
  // or allocate the same renamed channel. Dry runs remain independent.
  let pendingImport = Promise.resolve();
  function importBundle(options) {
    if (options?.dryRun) return importChannelBundle(options);
    const result = pendingImport.then(() => importChannelBundle(options));
    pendingImport = result.catch(() => {});
    return result;
  }

  return { exportChannelBundle, importChannelBundle: importBundle };
}
