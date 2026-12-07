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
async function downloadInstaller(installer, directory, request = fetch, signal) {
  const fs = require('node:fs/promises'), path = require('node:path');
  const { createHash } = require('node:crypto');
  await fs.mkdir(directory, { recursive: true });
  const folder = await fs.mkdtemp(path.join(directory, 'fox-update-'));
  const file = path.join(folder, 'Fox-CLI-Setup.exe');
  const idle = new AbortController();
  const idleTimer = setTimeout(() => idle.abort(new Error('安装包下载超时，请重试')), 30000);
  idleTimer.unref();
  try {
    const response = await request(installer.url, { signal: timeoutSignal(600000, signal ? AbortSignal.any([signal, idle.signal]) : idle.signal) });
    if (!response.ok || !response.body) throw new Error(`安装包下载失败（${response.status}）`);
    const handle = await fs.open(file, 'wx');
    const hash = createHash('sha256'); let size = 0;
    try {
      for await (const chunk of response.body) {
        idleTimer.refresh();
        size += chunk.length;
        if (size > 1024 ** 3) throw new Error('安装包超出大小限制');
        hash.update(chunk); await handle.writeFile(chunk);
      }
    } finally { await handle.close(); }
    if (size !== installer.size || hash.digest('hex') !== installer.digest) throw new Error('安装包校验失败，请重新检查更新');
    return file;
  } catch (error) {
    await fs.rm(folder, { recursive: true, force: true });
    throw idle.signal.reason || error;
  } finally { clearTimeout(idleTimer); }
}
async function cleanupInstallers(directory, keep) {
  const fs = require('node:fs/promises'), path = require('node:path');
  let entries;
  try { entries = await fs.readdir(directory); } catch { return 0; }
  let cleaned = 0;
  for (const entry of entries) {
    if (!entry.startsWith('fox-update-') || entry === keep) continue;
    try { await fs.rm(path.join(directory, entry), { recursive: true, force: true }); cleaned++; } catch {}
  }
  return cleaned;
}
module.exports = { checkUpdate, newer, downloadInstaller, cleanupInstallers };
