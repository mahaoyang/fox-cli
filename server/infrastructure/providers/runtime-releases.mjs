export const validVersion = v => /^\d+\.\d+\.\d+$/.test(v);

// Finds the latest official release of a runtime, with the checksum its publisher lists.
export async function findRelease(name, { fetch, platform: os, arch: cpu }, versionOverride) {
  const json = async url => {
    const response = await fetch(url, { signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'fox-cli-manager', accept: 'application/json' } });
    if (!response.ok) throw new Error(`版本查询失败 HTTP ${response.status}`);
    return response.json();
  };
  if (!['linux', 'win32'].includes(os) || !['x64', 'arm64'].includes(cpu)) throw new Error('当前平台暂不支持自动下载');
  if (name === 'agy') {
    const arch = cpu === 'x64' ? 'amd64' : 'arm64';
    const libc = os === 'linux' && process.report?.getReport().header.glibcVersionRuntime === undefined ? '_musl' : '';
    const platform = `${os === 'win32' ? 'windows' : 'linux'}_${arch}${libc}`;
    const manifest = await json(`https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/${platform}.json`);
    if (!validVersion(manifest.version || '')) throw new Error('Antigravity CLI 版本无效');
    if (!manifest.url?.startsWith('https://storage.googleapis.com/antigravity-public/antigravity-cli/')) throw new Error('未找到 Antigravity CLI 官方安装包');
    return { version: manifest.version, url: manifest.url, sha512: manifest.sha512, hashAlgo: 'sha512', raw: !manifest.url.endsWith('.tar.gz'), executable: 'antigravity' };
  }
  if (name === 'claude') {
    const base = 'https://downloads.claude.ai/claude-code-releases';
    const response = await fetch(base + '/latest', { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`Claude Code 版本查询失败 HTTP ${response.status}`);
    const version = (await response.text()).trim();
    if (!validVersion(version)) throw new Error('Claude Code 版本无效');
    const manifest = await json(`${base}/${version}/manifest.json`);
    const libc = os === 'linux' && process.report?.getReport().header.glibcVersionRuntime === undefined ? '-musl' : '';
    const platform = `${os}-${cpu}${libc}`;
    const executable = os === 'win32' ? 'claude.exe' : 'claude';
    return { version, url: `${base}/${version}/${platform}/${executable}`, sha256: manifest.platforms?.[platform]?.checksum, raw: true };
  }
  if (name === 'kiro-cli') {
    const base = 'https://prod.download.cli.kiro.dev/stable/';
    const m = await json(base + 'latest/manifest.json');
    const arch = cpu === 'x64' ? 'x86_64' : 'aarch64';
    const p = m.packages.find(p => os === 'win32' ? p.os === 'windows' && p.architecture === arch && p.fileType === 'msi' : p.fileType === 'tarGz' && p.architecture === arch && p.targetTriple.endsWith('-linux-musl'));
    if (!p || !/^[\w./-]+$/.test(p.download) || p.download.includes('..')) throw new Error('未找到官方安装包');
    return { version: m.version, url: base + p.download, sha256: p.sha256 };
  }
  if (name === 'codex') {
    const r = await json('https://api.github.com/repos/openai/codex/releases/' + (versionOverride ? 'tags/rust-v' + versionOverride : 'latest'));
    const version = r.tag_name?.replace(/^rust-v/, '');
    if (!validVersion(version || '') || (versionOverride && version !== versionOverride)) throw new Error('Codex 配套程序版本不匹配');
    const triple = `${cpu === 'x64' ? 'x86_64' : 'aarch64'}-${os === 'win32' ? 'pc-windows-msvc.exe.zip' : 'unknown-linux-musl.tar.gz'}`;
    const a = r.assets?.find(a => a.name === `codex-${triple}`);
    if (r.prerelease || r.draft || !a?.browser_download_url.startsWith('https://github.com/openai/codex/releases/download/')) throw new Error('未找到 Codex 官方稳定版');
    return { version, companions: ['codex-code-mode-host', ...(os === 'linux' ? ['bwrap'] : [])].flatMap(name => {
      const asset = r.assets.find(a => a.name === `${name}-${triple}`);
      if (!asset) { if (name === 'codex-code-mode-host' && (Number(version.split('.')[0]) > 0 || Number(version.split('.')[1]) >= 165)) throw new Error('官方发布缺少 Code Mode Host'); return []; }
      return [{ name, url: asset.browser_download_url, sha256: asset.digest?.replace(/^sha256:/, ''), executable: `${name}-${triple.replace(/\.(tar\.gz|zip)$/, '')}` }];
    }), url: a.browser_download_url, sha256: a.digest?.replace(/^sha256:/, ''), executable: `codex-${cpu === 'x64' ? 'x86_64' : 'aarch64'}-unknown-linux-musl` };
  }
  const r = await json('https://api.github.com/repos/SagerNet/sing-box/releases/latest');
  const version = r.tag_name?.replace(/^v/, ''), arch = cpu === 'x64' ? 'amd64' : 'arm64';
  const a = r.assets?.find(a => a.name === `sing-box-${version}-${os === 'win32' ? 'windows' : 'linux'}-${arch}.${os === 'win32' ? 'zip' : 'tar.gz'}`);
  if (r.prerelease || r.draft || !a || !a.browser_download_url.startsWith('https://github.com/SagerNet/sing-box/releases/download/')) throw new Error('未找到官方稳定版');
  let sha256 = a.digest?.replace(/^sha256:/, '');
  if (!sha256) {
    const checksum = r.assets.find(a => /checksums.*\.txt$/.test(a.name));
    if (checksum?.browser_download_url.startsWith('https://github.com/SagerNet/sing-box/releases/download/')) {
      const response = await fetch(checksum.browser_download_url, { signal: AbortSignal.timeout(30000) });
      if (response.ok) sha256 = (await response.text()).split('\n').find(line => line.trim().split(/\s+/).at(-1)?.replace(/^\*/, '') === a.name)?.split(/\s+/)[0];
    }
  }
  return { version, url: a.browser_download_url, sha256 };
}
