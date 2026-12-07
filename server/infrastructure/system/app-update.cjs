const RELEASES = 'https://github.com/mahaoyang/fox-cli/releases';
const API = 'https://api.github.com/repos/mahaoyang/fox-cli/releases/latest';
function versionParts(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value || '');
  return match && match.slice(1).map(Number);
}
function newer(target, current) {
  const a = versionParts(target), b = versionParts(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}
function timeoutSignal(ms, signal) {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
async function checkUpdate(current, request = fetch, signal) {
  const response = await request(API, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Fox-CLI' }, signal: timeoutSignal(8000, signal) });
  if (response.status === 404) return { current, available: false, published: false, url: RELEASES };
  if (!response.ok) throw new Error(`检查更新失败（GitHub ${response.status}）`);
  const release = await response.json();
  if (release.draft || release.prerelease || !versionParts(release.tag_name)) throw new Error('Release 版本号应为 v主版本.次版本.修订号');
  const assets = (release.assets || []).filter(a => a.state === 'uploaded' && /\.exe$/i.test(a.name) && /setup/i.test(a.name));
  const asset = assets.length === 1 ? assets[0] : assets.find(a => /x64/i.test(a.name));
  const url = asset?.browser_download_url;
  const trusted = typeof url === 'string' && url.startsWith(`${RELEASES}/download/`) && !new URL(url).search;
  return { current, latest: release.tag_name.replace(/^v/, ''), available: newer(release.tag_name, current), published: true, url: `${RELEASES}/tag/${encodeURIComponent(release.tag_name)}`,
    installer: trusted && /^sha256:[a-f0-9]{64}$/i.test(asset.digest || '') ? { url, digest: asset.digest.slice(7).toLowerCase(), size: asset.size } : null };
}
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

function partialName(installer) {
  if (!installer || !/^[a-f0-9]{64}$/.test(installer.digest) || !Number.isSafeInteger(installer.size)
    || installer.size < 1 || installer.size > 1024 ** 3) return null;
  return `partial-${installer.digest}-${installer.size}.part`;
}

async function cleanupPartialDownloads(directory, installer) {
  const keep = partialName(installer);
  const entries = await fs.readdir(directory).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  await Promise.all(entries.filter(name => /^partial-[a-f0-9]{64}-\d+\.part$/.test(name) && name !== keep)
    .map(name => fs.rm(path.join(directory, name), { force: true })));
}

async function downloadInstaller(installer, directory, request = fetch, signal, onProgress) {
  const name = partialName(installer);
  if (!name) throw new Error('安装包校验信息无效');
  await fs.mkdir(directory, { recursive: true });
  const partial = path.join(directory, name);
  const existing = await fs.lstat(partial).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  let offset = existing?.size ?? 0;
  if (existing && (!existing.isFile() || offset > installer.size)) {
    await fs.rm(partial, { force: true });
    offset = 0;
  }
  const emitProgress = () => {
    if (typeof onProgress !== 'function') return;
    const percent = Math.min(100, Math.floor((offset / installer.size) * 100));
    try { onProgress({ downloaded: offset, total: installer.size, percent }); } catch {}
  };

  const idle = new AbortController();
  const idleTimer = setTimeout(() => idle.abort(new Error('安装包下载超时，请重试')), 30000);
  idleTimer.unref();
  const downloadSignal = timeoutSignal(600000, signal ? AbortSignal.any([signal, idle.signal]) : idle.signal);
  let invalid = false;
  try {
    emitProgress();
    if (offset < installer.size) {
      const get = start => request(installer.url, {
        signal: downloadSignal,
        headers: start ? { Range: `bytes=${start}-` } : undefined,
      });
      let response = await get(offset);
      const validRange = response.status === 206
        && response.headers.get('content-range') === `bytes ${offset}-${installer.size - 1}/${installer.size}`;
      if (offset && (response.status === 416 || (response.status === 206 && !validRange))) {
        await response.body?.cancel().catch(() => {});
        await fs.rm(partial, { force: true });
        offset = 0;
        response = await get(0);
      }
      if (response.status === 200) offset = 0;
      else if (response.status !== 206 || !offset || !validRange) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`安装包下载失败（${response.status}）`);
      }
      if (!response.body) throw new Error('安装包下载内容为空');
      emitProgress();
      const handle = await fs.open(partial, offset ? 'a' : 'w');
      try {
        for await (const chunk of response.body) {
          idleTimer.refresh();
          offset += chunk.length;
          if (offset > installer.size) {
            invalid = true;
            throw new Error('安装包校验失败，请重新检查更新');
          }
          await handle.writeFile(chunk);
          emitProgress();
        }
      } finally { await handle.close(); }
      if (offset !== installer.size) throw new Error('安装包下载未完成，下次将继续下载');
    }
    clearTimeout(idleTimer);
    downloadSignal.throwIfAborted();
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(partial)) hash.update(chunk);
    if (hash.digest('hex') !== installer.digest) {
      invalid = true;
      throw new Error('安装包校验失败，请重新检查更新');
    }
    downloadSignal.throwIfAborted();
    const folder = await fs.mkdtemp(path.join(directory, 'fox-update-'));
    const file = path.join(folder, 'Fox-CLI-Setup.exe');
    try { await fs.rename(partial, file); }
    catch (error) { await fs.rm(folder, { recursive: true, force: true }); throw error; }
    return file;
  } catch (error) {
    if (invalid) await fs.rm(partial, { force: true });
    throw idle.signal.reason || error;
  } finally { clearTimeout(idleTimer); }
}
async function cleanupInstallers(directory, keep) {
  let entries;
  try { entries = await fs.readdir(directory); } catch { return 0; }
  let cleaned = 0;
  for (const entry of entries) {
    if (!entry.startsWith('fox-update-') || entry === keep) continue;
    try { await fs.rm(path.join(directory, entry), { recursive: true, force: true }); cleaned++; } catch {}
  }
  return cleaned;
}
module.exports = { checkUpdate, newer, downloadInstaller, cleanupInstallers, cleanupPartialDownloads };
