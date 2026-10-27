import { writeJson } from './server/storage.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createGunzip } from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execute = promisify(execFile);
const names = ['kiro-cli', 'sing-box', 'codex'];
const validVersion = v => /^\d+\.\d+\.\d+$/.test(v);

// Extract only regular executable files to fixed destinations; never trust archive paths.
export async function extractBinaries(archive, destination, wanted) {
  let buffer = Buffer.alloc(0), remaining = 0, padding = 0, output = null, total = 0;
  const found = new Set();
  try {
    for await (const chunk of fs.createReadStream(archive).pipe(createGunzip())) {
      total += chunk.length;
      if (total > 2 * 1024 ** 3) throw new Error('解压大小超出限制');
      buffer = Buffer.concat([buffer, chunk]);
      while (true) {
        if (remaining) {
          const size = Math.min(remaining, buffer.length);
          if (!size) break;
          if (output) await output.write(buffer.subarray(0, size));
          buffer = buffer.subarray(size); remaining -= size;
          if (remaining) break;
          if (output) { await output.close(); output = null; }
        }
        if (padding) { const size = Math.min(padding, buffer.length); buffer = buffer.subarray(size); padding -= size; if (padding) break; }
        if (buffer.length < 512) break;
        const header = buffer.subarray(0, 512); buffer = buffer.subarray(512);
        if (header.every(b => b === 0)) continue;
        const text = (start, end) => header.subarray(start, end).toString().split('\0')[0];
        const size = parseInt(text(124, 136).trim() || '0', 8);
        if (!Number.isSafeInteger(size) || size < 0 || size > 1024 ** 3) throw new Error('无效的压缩包');
        remaining = size; padding = (512 - size % 512) % 512;
        const name = path.posix.basename(text(0, 100));
        if (wanted.includes(name) && [0, 48].includes(header[156])) {
          if (found.has(name) || !size) throw new Error('压缩包包含重复或空程序');
          found.add(name); output = await fs.promises.open(path.join(destination, name), 'wx', 0o700);
        }
      }
    }
    if (remaining || padding || output) throw new Error('压缩包不完整');
    if (!found.has(wanted[0])) throw new Error('压缩包缺少程序');
    return found;
  } finally { if (output) await output.close(); }
}

export class RuntimeManager {
  constructor(data, { fetcher = fetch, platform = process.platform, arch = process.arch } = {}) {
    this.root = path.join(data, 'runtimes'); this.fetch = fetcher; this.platform = platform; this.arch = arch;
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    this.file = path.join(this.root, 'versions.json');
    try { this.records = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.records = {}; }
    this.jobs = new Map(); this.activity = {};
  }
  check(name) { if (!names.includes(name)) throw new Error('未知组件'); }
  save() { writeJson(this.file, this.records); }
  binary(name, version = this.records[name]?.current) {
    this.check(name); if (!validVersion(version || '')) throw new Error(`${name} 尚未安装`);
    return path.join(this.root, name, version, name + (this.platform === 'win32' ? '.exe' : ''));
  }
  status() { return names.map(name => ({ name, current: this.records[name]?.current || null, versions: this.records[name]?.versions || [], ...this.activity[name], busy: this.jobs.has(name) })); }
  async json(url) { const r = await this.fetch(url, { signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'fox-cli-manager', accept: 'application/json' } }); if (!r.ok) throw new Error(`版本查询失败 HTTP ${r.status}`); return r.json(); }
  async release(name) {
    this.check(name);
    if (!['linux', 'win32'].includes(this.platform) || !['x64', 'arm64'].includes(this.arch)) throw new Error('当前平台暂不支持自动下载');
    if (name === 'kiro-cli') {
      const base = 'https://prod.download.cli.kiro.dev/stable/';
      const m = await this.json(base + 'latest/manifest.json');
      const arch = this.arch === 'x64' ? 'x86_64' : 'aarch64';
      const p = m.packages.find(p => this.platform === 'win32' ? p.os === 'windows' && p.architecture === arch && p.fileType === 'msi' : p.fileType === 'tarGz' && p.architecture === arch && p.targetTriple.endsWith('-linux-musl'));
      if (!p || !/^[\w./-]+$/.test(p.download) || p.download.includes('..')) throw new Error('未找到官方安装包');
      return { version: m.version, url: base + p.download, sha256: p.sha256 };
    }
    if (name === 'codex') {
      const r = await this.json('https://api.github.com/repos/openai/codex/releases/latest');
      const version = r.tag_name?.replace(/^rust-v/, '');
      const triple = `${this.arch === 'x64' ? 'x86_64' : 'aarch64'}-${this.platform === 'win32' ? 'pc-windows-msvc.exe.zip' : 'unknown-linux-musl.tar.gz'}`;
      const a = r.assets?.find(a => a.name === `codex-${triple}`);
      if (r.prerelease || r.draft || !a?.browser_download_url.startsWith('https://github.com/openai/codex/releases/download/')) throw new Error('未找到 Codex 官方稳定版');
      return { version, url: a.browser_download_url, sha256: a.digest?.replace(/^sha256:/, ''), executable: `codex-${this.arch === 'x64' ? 'x86_64' : 'aarch64'}-unknown-linux-musl` };
    }
    const r = await this.json('https://api.github.com/repos/SagerNet/sing-box/releases/latest');
    const version = r.tag_name?.replace(/^v/, ''), arch = this.arch === 'x64' ? 'amd64' : 'arm64';
    const a = r.assets?.find(a => a.name === `sing-box-${version}-${this.platform === 'win32' ? 'windows' : 'linux'}-${arch}.${this.platform === 'win32' ? 'zip' : 'tar.gz'}`);
    if (r.prerelease || r.draft || !a || !a.browser_download_url.startsWith('https://github.com/SagerNet/sing-box/releases/download/')) throw new Error('未找到官方稳定版');
    let sha256 = a.digest?.replace(/^sha256:/, '');
    if (!sha256) {
      const checksum = r.assets.find(a => /checksums.*\.txt$/.test(a.name));
      if (checksum?.browser_download_url.startsWith('https://github.com/SagerNet/sing-box/releases/download/')) {
        const response = await this.fetch(checksum.browser_download_url, { signal: AbortSignal.timeout(30000) });
        if (response.ok) sha256 = (await response.text()).split('\n').find(line => line.trim().split(/\s+/).at(-1)?.replace(/^\*/, '') === a.name)?.split(/\s+/)[0];
      }
    }
    return { version, url: a.browser_download_url, sha256 };
  }
  async verify(name, directory, version) {
    const { stdout } = await execute(path.join(directory, name + (this.platform === 'win32' ? '.exe' : '')), [name === 'sing-box' ? 'version' : '--version'], { windowsHide: true, timeout: 15000, maxBuffer: 65536, env: { ...process.env, PATH: directory + path.delimiter + (process.env.PATH || ''), HOME: directory, USERPROFILE: directory, LOCALAPPDATA: path.join(directory, 'AppData', 'Local'), APPDATA: path.join(directory, 'AppData', 'Roaming'), KIRO_HOME: path.join(directory, '.kiro'), XDG_CONFIG_HOME: directory, XDG_DATA_HOME: directory } });
    if (!stdout.includes(version)) throw new Error('程序版本检查失败');
    if (name === 'codex') {
      const { stdout: help } = await execute(path.join(directory, 'codex' + (this.platform === 'win32' ? '.exe' : '')), ['app-server', '--help'], { windowsHide: true, timeout: 15000, maxBuffer: 65536 });
      if (!help.includes('stdio://')) throw new Error('此 Codex 版本不支持 App Server');
    }
    if (name === 'kiro-cli') {
      const { stdout: help } = await execute(path.join(directory, this.platform === 'win32' ? 'kiro-cli.exe' : 'kiro-cli-chat'), ['acp', '--agent-engine=v3', '--help'], { windowsHide: true, timeout: 15000, maxBuffer: 65536, env: { ...process.env, PATH: directory + path.delimiter + (process.env.PATH || ''), HOME: directory, USERPROFILE: directory, LOCALAPPDATA: path.join(directory, 'AppData', 'Local'), APPDATA: path.join(directory, 'AppData', 'Roaming'), KIRO_HOME: path.join(directory, '.kiro'), XDG_CONFIG_HOME: directory, XDG_DATA_HOME: directory } });
      if (!help.includes('agent-engine')) throw new Error('此 Kiro 版本不支持所需 ACP');
    }
  }
  start(name) {
    this.check(name);
    if (this.jobs.has(name)) return this.jobs.get(name);
    this.activity[name] = { phase: '查询版本', error: null, downloaded: 0 };
    const job = this.install(name).catch(error => { this.activity[name] = { phase: '失败', error: error.message }; throw error; }).finally(() => this.jobs.delete(name));
    this.jobs.set(name, job); return job;
  }
  async install(name) {
    const release = await this.release(name);
    if (!validVersion(release.version) || !/^[a-f0-9]{64}$/i.test(release.sha256 || '')) throw new Error('官方版本或 SHA256 校验信息无效');
    const previous = this.records[name] || { versions: [] };
    const parent = path.join(this.root, name), destination = path.join(parent, release.version);
    if (previous.versions.some(v => v.version === release.version) && fs.existsSync(this.binary(name, release.version))) {
      await this.verify(name, destination, release.version);
      this.records[name] = { ...previous, current: release.version };
      try { this.save(); } catch (e) { this.records[name] = previous; throw e; }
      this.activity[name] = { phase: '已是最新稳定版', error: null }; return;
    }
    await fs.promises.mkdir(parent, { recursive: true, mode: 0o700 });
    const stage = await fs.promises.mkdtemp(path.join(parent, '.download-'));
    const archive = path.join(stage, 'package.tar.gz'), unpacked = path.join(stage, 'bin');
    await fs.promises.mkdir(unpacked);
    try {
      this.activity[name] = { phase: '下载中', error: null, downloaded: 0 };
      const response = await this.fetch(release.url, { signal: AbortSignal.timeout(600000) });
      if (!response.ok || !response.body) throw new Error(`下载失败 HTTP ${response.status}`);
      const hash = createHash('sha256'); let received = 0;
      const activity = this.activity[name]; activity.total = Number(response.headers.get('content-length')) || null;
      await pipeline(Readable.from((async function* () { for await (const part of response.body) { received += part.length; if (received > 1024 ** 3) throw new Error('下载文件过大'); activity.downloaded = received; hash.update(part); yield part; } })()), fs.createWriteStream(archive, { flags: 'wx', mode: 0o600 }));
      if (hash.digest('hex') !== release.sha256.toLowerCase()) throw new Error('SHA256 校验失败，已保留原版本');
      this.activity[name].phase = '校验程序';
      if (this.platform === 'win32') {
        const extracted = path.join(stage, 'extracted');
        await fs.promises.mkdir(extracted);
        if (name === 'kiro-cli') {
          const msi = path.join(stage, 'package.msi'); await fs.promises.rename(archive, msi);
          await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$p=Start-Process msiexec.exe -ArgumentList @('/a', ('"'+$env:FOX_ARCHIVE+'"'), '/qn', ('TARGETDIR="'+$env:FOX_EXTRACT+'"')) -Wait -PassThru; exit $p.ExitCode`], { env: { ...process.env, FOX_ARCHIVE: msi, FOX_EXTRACT: extracted }, windowsHide: true, timeout: 180000 });
        } else {
          const zip = path.join(stage, 'package.zip'); await fs.promises.rename(archive, zip);
          await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Expand-Archive -LiteralPath $env:FOX_ARCHIVE -DestinationPath $env:FOX_EXTRACT'], { env: { ...process.env, FOX_ARCHIVE: zip, FOX_EXTRACT: extracted }, windowsHide: true, timeout: 180000 });
        }
        const copy = async directory => { for (const item of await fs.promises.readdir(directory, { withFileTypes: true })) { const file = path.join(directory, item.name); if (item.isDirectory()) await copy(file); else if (/\.(exe|dll)$/i.test(item.name)) await fs.promises.copyFile(file, path.join(unpacked, name === 'codex' && /^codex-[^-]+-pc-windows-msvc\.exe$/.test(item.name) ? 'codex.exe' : item.name)); } };
        await copy(extracted);
      } else {
        await extractBinaries(archive, unpacked, name === 'codex' ? [release.executable] : name === 'kiro-cli' ? ['kiro-cli', 'kiro-cli-chat', 'kiro-cli-term'] : ['sing-box']);
        if (name === 'codex') await fs.promises.rename(path.join(unpacked, release.executable), path.join(unpacked, 'codex'));
        if (name === 'kiro-cli' && !fs.existsSync(path.join(unpacked, 'kiro-cli-chat'))) throw new Error('缺少 Kiro chat 程序');
      }
      await this.verify(name, unpacked, release.version);
      // Recover an uncommitted directory left by an interrupted install.
      if (!previous.versions.some(v => v.version === release.version)) await fs.promises.rm(destination, { recursive: true, force: true });
      await fs.promises.rename(unpacked, destination);
      this.records[name] = { current: release.version, versions: [...previous.versions, { version: release.version, installedAt: new Date().toISOString(), sha256: release.sha256 }] };
      try { this.save(); } catch (error) { this.records[name] = previous; await fs.promises.rm(destination, { recursive: true, force: true }); throw error; }
      this.activity[name] = { phase: '就绪', error: null };
    } finally { await fs.promises.rm(stage, { recursive: true, force: true }); }
  }
  async resolve(name, override) {
    if (override && override !== name) return override;
    if (!this.records[name]?.current || !fs.existsSync(this.binary(name))) await this.start(name);
    return this.binary(name);
  }
  async rollback(name, version) {
    this.check(name);
    if (this.jobs.has(name)) throw new Error('请等待下载完成');
    if (!validVersion(version || '') || !this.records[name]?.versions.some(v => v.version === version)) throw new Error('请选择本地已校验版本');
    // Lock rollback against upgrades and first-use downloads too.
    const job = (async () => {
      await this.verify(name, path.dirname(this.binary(name, version)), version);
      const old = this.records[name].current;
      this.records[name].current = version;
      try { this.save(); } catch (e) { this.records[name].current = old; throw e; }
      this.activity[name] = { phase: '已切换，下次启动生效', error: null };
    })().finally(() => this.jobs.delete(name));
    this.jobs.set(name, job); return job;
  }
}
