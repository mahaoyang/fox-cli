import { probeRuntime } from './runtime-probe.mjs';
import { installedBinary } from '../processes/installed-binary.mjs';
import { inspectStandaloneSystemTarget, replaceStandaloneSystemBinary, standaloneSystemTargetForNewInstall, systemRuntimeEnvironment, uninstallSystemRuntime, updateSystemRuntime } from './system-runtime-update.mjs';
import { extractBinaries } from './runtime-archive.mjs';
import { downloadPackage, fetchRuntime, packageDigest } from './runtime-download.mjs';
import { findRelease, validVersion } from './runtime-releases.mjs';
import { writeJson } from '../persistence/json.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
const execute = promisify(execFile);
const expandZip = (zip, target) => execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Expand-Archive -LiteralPath $env:FOX_ARCHIVE -DestinationPath $env:FOX_EXTRACT'], { env: { ...process.env, FOX_ARCHIVE: zip, FOX_EXTRACT: target }, windowsHide: true, timeout: 180000 });
const names = ['kiro-cli', 'sing-box', 'codex', 'claude', 'agy'];


export class RuntimeManager {
  constructor(data, { fetcher = fetchRuntime, platform = process.platform, arch = process.arch, runtimeProbe = probeRuntime, findSystemBinary = installedBinary, runSystemUpdate = updateSystemRuntime, runSystemUninstall = uninstallSystemRuntime } = {}) {
    this.probe = runtimeProbe;
    this.findSystemBinary = findSystemBinary;
    this.runSystemUpdate = runSystemUpdate;
    this.runSystemUninstall = runSystemUninstall;
    this.root = path.join(data, 'runtimes'); this.fetch = fetcher; this.platform = platform; this.arch = arch;
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    this.file = path.join(this.root, 'versions.json');
    try { this.records = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.records = {}; }
    this.jobs = new Map(); this.uninstalls = new Set(); this.repairs = new Map(); this.activity = {}; this.latest = {}; this.systemCache = new Map();
  }
  detectSystem(name) {
    const binary = this.findSystemBinary(name);
    if (!binary) { this.systemCache.delete(name); return null; }
    try {
      const actual = fs.realpathSync(binary);
      if (actual.startsWith(path.resolve(this.root) + path.sep)) return null;
      const stat = fs.statSync(binary);
      const cached = this.systemCache.get(name);
      if (cached && cached.binary === binary && cached.mtimeMs === stat.mtimeMs && cached.ino === stat.ino) return cached;
      let version = null;
      try {
        const stdout = execFileSync(binary, [name === 'sing-box' ? 'version' : '--version'], {
          timeout: 2500, windowsHide: true, encoding: 'utf8', env: systemRuntimeEnvironment(), stdio: ['ignore', 'pipe', 'pipe'],
        });
        version = stdout.match(/\d+\.\d+\.\d+/)?.[0] || null;
      } catch {}
      const result = { binary, version, mtimeMs: stat.mtimeMs, ino: stat.ino };
      this.systemCache.set(name, result);
      return result;
    } catch { return null; }
  }
  check(name) { if (!names.includes(name)) throw new Error('未知组件'); }
  save() { writeJson(this.file, this.records); }
  binary(name, version = this.records[name]?.current) {
    this.check(name); if (!validVersion(version || '')) throw new Error(`${name} 尚未安装`);
    return path.join(this.root, name, version, name + (this.platform === 'win32' ? '.exe' : ''));
  }
  versionGroups(record = {}) {
    const available = new Set((record.versions || []).map(v => v.version));
    const unique = values => [...new Set(values.filter(v => available.has(v)))];
    const groups = {
      validated: unique(record.validatedVersions || []).slice(0, 2),
      user: unique(record.userVersions || []).slice(0, 2)
    };
    if (available.has(record.current) && ![...groups.validated, ...groups.user].includes(record.current)) {
      groups.user = [record.current, ...groups.user].slice(0, 2);
    }
    return groups;
  }
  installedRecord(previous, version, user) {
    const groups = this.versionGroups(previous);
    const key = user ? 'user' : 'validated';
    if (!groups[key].includes(version)) groups[key] = [version, ...groups[key]].slice(0, 2);
    return { ...previous, current: version, validatedVersions: groups.validated, userVersions: groups.user,
      validatedVersion: groups.validated[0] || null, userVersion: groups.user[0] || null };
  }
  status() {
    return names.map(name => {
      const record = this.records[name];
      const systemInstall = this.detectSystem(name);
      return {
        name,
        ...this.versionGroups(record),
        currentValidated: this.versionGroups(record).validated.includes(record?.current),
        current: record?.current || null,
        systemInstall: systemInstall && { path: systemInstall.binary, version: systemInstall.version },
        versions: record?.versions || [],
        validatedVersion: record?.validatedVersion || null,
        userVersion: record?.userVersion || null,
        latest: this.latest[name] || null,
        ...this.activity[name],
        busy: this.jobs.has(name) || this.uninstalls.has(name),
      };
    });
  }
  async checkUpdates() {
    return Promise.all(names.map(async name => {
      try {
        const release = await this.release(name);
        this.latest[name] = { version: release.version };
        if (!this.jobs.has(name) && !this.uninstalls.has(name) && !this.repairs.has(name)) await this.evictStalePackages(name, release.version);
      } catch (error) { this.latest[name] = { error: error.message }; }
      return { name, ...this.latest[name] };
    }));
  }
  async evictStalePackages(name, targetVersion) {
    if (!validVersion(targetVersion || '')) return;
    const parent = this.safeParent(name);
    if (!fs.existsSync(parent)) return;
    for (const entry of await fs.promises.readdir(parent)) {
      const match = /^\.(?:package|download)-(\d+\.\d+\.\d+)-/.exec(entry);
      if (match && match[1] !== targetVersion) {
        await fs.promises.rm(path.join(parent, entry), { recursive: true, force: true }).catch(() => {});
      }
    }
  }
  packageNeededForReuse(name, version, systemInstalledVersion) {
    const managedDone = this.records[name]?.current === version;
    const systemVersion = systemInstalledVersion ?? this.detectSystem(name)?.version;
    let standaloneTarget = null;
    try {
      const sys = this.detectSystem(name);
      if (sys) standaloneTarget = inspectStandaloneSystemTarget(name, sys.binary);
    } catch {}
    const systemPending = Boolean(standaloneTarget) && systemVersion !== version;
    const managedPending = Boolean(this.records[name]?.current) && !managedDone;
    return systemPending || managedPending;
  }
  // Only direct managed children are removable; never traverse replaced roots.
  safeParent(name) {
    this.check(name);
    const parent = path.join(this.root, name);
    for (const directory of [this.root, parent]) {
      if (fs.existsSync(directory) && (fs.lstatSync(directory).isSymbolicLink() || fs.realpathSync(directory) !== path.resolve(directory))) throw new Error('运行时目录路径已改变，未清理');
    }
    return parent;
  }
  prune(name, history = 0) {
    const parent = this.safeParent(name), record = this.records[name];
    if (!record || this.inUse?.(name)) return 0;
    const old = record.versions || [];
    const groups = this.versionGroups(record);
    const keep = history === 0 ? new Set(record.current ? [record.current] : []) : new Set([...groups.validated, ...groups.user]);
    // The active selection is never pruned.
    if (record.current) keep.add(record.current);
    // Keep at least one previous sing-box version as a local fallback to prevent network suicide.
    if (name === 'sing-box') {
      const fallback = [...old].reverse().find(v => v.version && v.version !== record.current && fs.existsSync(this.binary(name, v.version)));
      if (fallback) keep.add(fallback.version);
    }
    record.validatedVersions = groups.validated.filter(v => keep.has(v));
    record.userVersions = groups.user.filter(v => keep.has(v));
    record.validatedVersion = record.validatedVersions[0] || null;
    record.userVersion = record.userVersions[0] || null;
    let cleaned = 0;
    const latestKnown = this.latest[name]?.version;
    for (const entry of fs.existsSync(parent) ? fs.readdirSync(parent) : []) {
      const pkg = /^\.(?:package|download)-(\d+\.\d+\.\d+)-/.exec(entry);
      if (pkg) {
        const pkgVersion = pkg[1];
        const staleByLatest = validVersion(latestKnown || '') && pkgVersion !== latestKnown;
        const staleByCurrent = record.current && pkgVersion.localeCompare(record.current, undefined, { numeric: true }) < 0;
        const fulfilledBoth = entry.startsWith('.package-') && pkgVersion === record.current && !this.packageNeededForReuse(name, pkgVersion);
        if (staleByLatest || staleByCurrent || fulfilledBoth) {
          fs.rmSync(path.join(parent, entry), { recursive: true, force: true });
        }
        continue;
      }
      if (!validVersion(entry) || keep.has(entry)) continue;
      fs.rmSync(path.join(parent, entry), { recursive: true, force: true }); cleaned++;
    }
    record.versions = old.filter(v => keep.has(v.version));
    try { this.save(); } catch (error) { record.versions = old.filter(v => fs.existsSync(path.join(parent, v.version))); throw error; }
    return cleaned;
  }
  uninstall(name) {
    this.check(name);
    if (this.jobs.has(name) || this.uninstalls.has(name) || this.repairs.has(name) || this.inUse?.(name)) throw new Error('组件正在使用，请先断开并等待安装结束');
    this.removeManagedRuntime(name);
    delete this.activity[name];
  }
  removeManagedRuntime(name) {
    const parent = this.safeParent(name);
    fs.rmSync(parent, { recursive: true, force: true });
    delete this.records[name];
    this.save();
  }
  async uninstallSystem(name) {
    this.check(name);
    if (this.jobs.has(name) || this.uninstalls.has(name) || this.repairs.has(name)) throw new Error('请等待当前操作完成');
    const current = this.detectSystem(name);
    const parent = this.safeParent(name);
    if (this.inUse?.(name, current?.binary)) throw new Error('该程序正在使用，请先断开连接');
    this.uninstalls.add(name);
    this.activity[name] = { phase: '卸载中', systemOperation: true };
    try {
      if (current) {
        await this.runSystemUninstall(name, current.binary);
        this.systemCache.delete(name);
      }
      if (this.records[name] || fs.existsSync(parent)) this.removeManagedRuntime(name);
      delete this.activity[name];
    } catch (error) {
      this.activity[name] = { phase: '卸载失败', error: error.message, systemOperation: true };
      throw error;
    } finally {
      this.uninstalls.delete(name);
    }
  }
  cleanupLegacyManaged() {
    let cleaned = 0, skipped = 0;
    const errors = [];
    for (const name of names) {
      const parent = path.join(this.root, name);
      if (!this.records[name] && !fs.existsSync(parent)) continue;
      if (this.jobs.has(name) || this.uninstalls.has(name) || this.repairs.has(name) || this.inUse?.(name)) { skipped++; continue; }
      try { this.uninstall(name); cleaned++; }
      catch (error) { errors.push(`${name}：${error.message}`); }
    }
    return { cleaned, skipped, errors };
  }
  cleanup(kind) {
    if (!['versions', 'packages'].includes(kind)) throw new Error('未知缓存类型');
    let cleaned = 0, skipped = 0;
    const errors = [];
    for (const name of names) {
      if (this.jobs.has(name) || this.uninstalls.has(name) || this.repairs.has(name) || this.inUse?.(name)) { skipped++; continue; }
      try {
        const parent = this.safeParent(name);
        if (kind === 'versions') { cleaned += this.prune(name, 0); continue; }
        // Remove resumable package files and abandoned installation staging directories.
        for (const entry of fs.existsSync(parent) ? fs.readdirSync(parent) : []) {
          if (!entry.startsWith('.download-') && !entry.startsWith('.package-')) continue;
          try { fs.rmSync(path.join(parent, entry), { recursive: true, force: true }); cleaned++; }
          catch (error) { errors.push(`${name}/${entry}：${error.message}`); }
        }
        for (const version of fs.existsSync(parent) ? fs.readdirSync(parent) : []) {
          if (!validVersion(version)) continue;
          const directory = path.join(parent, version);
          try {
            if (fs.lstatSync(directory).isSymbolicLink() || !fs.statSync(directory).isDirectory()) continue;
            for (const entry of fs.readdirSync(directory)) if (entry.startsWith('.companions-')) {
              try { fs.rmSync(path.join(directory, entry), { recursive: true, force: true }); cleaned++; }
              catch (error) { errors.push(`${name}/${version}/${entry}：${error.message}`); }
            }
          } catch (error) { errors.push(`${name}/${version}：${error.message}`); }
          }
      } catch (error) { errors.push(`${name}：${error.message}`); }
    }
    return { cleaned, skipped, errors };
  }
  release(name, version) { this.check(name); return findRelease(name, this, version); }
  async ensureCompanions(name, directory, version, release, activity) {
    if (name !== 'codex') return;
    const marker = path.join(directory, '.companions.json');
    try {
      const files = JSON.parse(await fs.promises.readFile(marker, 'utf8'));
      if (Array.isArray(files) && files.every(file => /^[\w.-]+$/.test(file))) {
        for (const file of files) await fs.promises.access(path.join(directory, file), this.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
        return;
      }
    } catch {}
    release ||= await this.release(name, version);
    const stage = await fs.promises.mkdtemp(path.join(directory, '.companions-'));
    const files = [];
    try {
      for (const asset of release.companions || []) {
        if (!/^[a-f0-9]{64}$/i.test(asset.sha256 || '') || !asset.url.startsWith('https://github.com/openai/codex/releases/download/')) throw new Error('配套程序校验信息无效');
        const archive = path.join(stage, asset.name + '.part');
        const download = activity || {};
        Object.assign(download, { phase: '下载配套程序', downloaded: 0, total: null });
        await downloadPackage(this.fetch, asset, archive, download);
        download.phase = '安装配套程序';
        if (this.platform === 'win32') {
          const zip = archive + '.zip'; await fs.promises.rename(archive, zip);
          await expandZip(zip, stage);
        } else await extractBinaries(archive, stage, [asset.executable]);
        const file = asset.name + (this.platform === 'win32' ? '.exe' : '');
        await fs.promises.rename(path.join(stage, asset.executable), path.join(directory, file));
        files.push(file);
        await fs.promises.rm(archive, { force: true });
      }
      writeJson(marker, files);
    } finally { await fs.promises.rm(stage, { recursive: true, force: true }); }
  }
  async verify(name, directory, version) {
    const { stdout } = await execute(path.join(directory, name + (this.platform === 'win32' ? '.exe' : '')), [name === 'sing-box' ? 'version' : '--version'], { windowsHide: true, timeout: 15000, maxBuffer: 65536, env: { ...process.env, PATH: directory + path.delimiter + (process.env.PATH || ''), HOME: directory, USERPROFILE: directory, LOCALAPPDATA: path.join(directory, 'AppData', 'Local'), APPDATA: path.join(directory, 'AppData', 'Roaming'), KIRO_HOME: path.join(directory, '.kiro'), XDG_CONFIG_HOME: directory, XDG_DATA_HOME: directory } });
    if (!stdout.includes(version)) throw new Error('程序版本检查失败');
    if (name === 'codex') {
      const { stdout: help } = await execute(path.join(directory, 'codex' + (this.platform === 'win32' ? '.exe' : '')), ['app-server', '--help'], { windowsHide: true, timeout: 15000, maxBuffer: 65536 });
      if (!help.includes('stdio://')) throw new Error('此 Codex 版本不支持 App Server');
    }
    if (name === 'codex' || name === 'kiro-cli') await this.probe(name, path.join(directory, name + (this.platform === 'win32' ? '.exe' : '')));
  }
  start(name, { user = false, system = false } = {}) {
    this.check(name);
    if (this.uninstalls.has(name)) throw new Error('请等待卸载完成');
    if (this.jobs.has(name)) return this.jobs.get(name);
    this.activity[name] = { phase: '查询版本', error: null, downloaded: 0, systemOperation: system };
    const job = (system ? this.installSystem(name) : this.install(name, { user })).catch(error => {
      const cleanupError = this.activity[name]?.cleanupError;
      this.activity[name] = { phase: '失败', systemOperation: system, error: cleanupError ? `${error.message}；${cleanupError}` : error.message, cleanupError };
      throw error;
    }).finally(() => this.jobs.delete(name));
    this.jobs.set(name, job); return job;
  }
  async installSystem(name) {
    const current = this.detectSystem(name);
    if (current && this.inUse?.(name, current.binary)) throw new Error('该程序正在使用，请先断开连接');
    const release = await this.release(name);
    this.latest[name] = { version: release.version };
    if (!current) {
      return this.install(name, { release, systemTarget: standaloneSystemTargetForNewInstall(name, this.platform) });
    }
    if (current.version && current.version.localeCompare(release.version, undefined, { numeric: true }) >= 0) {
      await this.evictStalePackages(name, release.version);
      if (!this.packageNeededForReuse(name, release.version, current.version)) {
        await this.clearDownloads(this.safeParent(name), []);
      }
      this.activity[name] = { phase: '系统版本已是最新', systemOperation: true };
      return;
    }
    const standaloneTarget = inspectStandaloneSystemTarget(name, current.binary);
    if (standaloneTarget) {
      return this.install(name, { release, systemTarget: standaloneTarget });
    }
    const activity = this.activity[name];
    if (this.inUse?.(name, current.binary) || this.detectSystem(name)?.binary !== current.binary) {
      throw new Error('系统程序正在使用或安装路径已变化');
    }
    activity.phase = '官方更新中';
    await this.runSystemUpdate(name, current.binary, line => {
      const phase = /installing|extracting|unpacking|安装中|解压/i.test(line) ? '安装中'
        : /download|下载/i.test(line) ? '下载中' : null;
      if (phase && phase !== activity.phase) {
        activity.phase = phase;
        delete activity.percent;
      }
      const percent = line.match(/(?:^|[^\d])(\d{1,3}(?:\.\d+)?)\s*%/);
      if (percent && Number(percent[1]) <= 100) activity.percent = Math.max(activity.percent ?? 0, Math.round(Number(percent[1])));
    });
    activity.phase = '验证安装';
    delete activity.percent;
    this.systemCache.delete(name);
    const installed = this.detectSystem(name);
    if (!installed?.version || (current.version && installed.version.localeCompare(current.version, undefined, { numeric: true }) <= 0)) {
      throw new Error('系统版本未更新，请检查原安装方式或权限');
    }
    await this.evictStalePackages(name, release.version);
    this.activity[name] = { phase: '系统更新完成', systemOperation: true };
  }
  async clearDownloads(parent, exclude) {
    if (!fs.existsSync(parent)) return;
    for (const entry of await fs.promises.readdir(parent)) {
      if ((!entry.startsWith('.download-') && !entry.startsWith('.package-')) || exclude.includes(entry)) continue;
      await fs.promises.rm(path.join(parent, entry), { recursive: true, force: true });
    }
  }
  async install(name, { user = false, release, systemTarget } = {}) {
    release ||= await this.release(name);
    this.latest[name] = { version: release.version };
    const algo = release.hashAlgo === 'sha512' ? 'sha512' : 'sha256';
    const checksum = (algo === 'sha512' ? release.sha512 : release.sha256) || '';
    const validChecksum = algo === 'sha512' ? /^[a-f0-9]{128}$/i.test(checksum) : /^[a-f0-9]{64}$/i.test(checksum);
    if (!validVersion(release.version) || !validChecksum) throw new Error(`官方版本或 ${algo.toUpperCase()} 校验信息无效`);
    const previous = this.records[name] || { versions: [] };
    const parent = this.safeParent(name), destination = path.join(parent, release.version);
    const packageName = `.package-${release.version}-${checksum.toLowerCase()}`;
    if (!systemTarget && previous.versions.some(v => v.version === release.version) && fs.existsSync(this.binary(name, release.version))) {
      this.activity[name].phase = '验证安装';
      await this.ensureCompanions(name, destination, release.version, release, this.activity[name]);
      this.activity[name].phase = '验证安装';
      await this.verify(name, destination, release.version);
      if (this.beforeActivate) await this.beforeActivate(name, this.binary(name, release.version), release.version);
      this.records[name] = this.installedRecord(previous, release.version, user);
      try { this.save(); } catch (e) { this.records[name] = previous; throw e; }
      this.prune(name);
      await this.clearDownloads(parent, this.packageNeededForReuse(name, release.version) ? [packageName] : []);
      this.activity[name] = { phase: '已是最新稳定版', error: null }; return;
    }
    await fs.promises.mkdir(parent, { recursive: true, mode: 0o700 });
    const stage = await fs.promises.mkdtemp(path.join(parent, '.download-'));
    const archive = path.join(stage, 'package.tar.gz'), unpacked = path.join(stage, 'bin');
    const partial = path.join(parent, '.download-' + release.version + '-' + checksum.slice(0, 64).toLowerCase() + '.part');
    const cached = path.join(parent, packageName);
    try {
      await fs.promises.mkdir(unpacked);
      this.activity[name] = { phase: '下载中', error: null, downloaded: 0, systemOperation: Boolean(systemTarget) };
      // Keep one verified package per component so either install target can reuse it.
      // An invalid cached file is removed before falling back to the resumable download.
      let useCache = false;
      const cachedStat = await fs.promises.lstat(cached).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (cachedStat) {
        useCache = cachedStat.isFile() && await packageDigest(cached, algo) === checksum.toLowerCase();
        if (!useCache) await fs.promises.unlink(cached);
      }
      if (!useCache) {
        await downloadPackage(this.fetch, release, partial, this.activity[name]);
        await fs.promises.rename(partial, cached);
      }
      await fs.promises.copyFile(cached, archive, fs.constants.COPYFILE_FICLONE);
      await this.clearDownloads(parent, [path.basename(stage), packageName]);
      this.activity[name].phase = '安装中';
      if (release.raw) {
        const executable = path.basename(this.binary(name, release.version));
        await fs.promises.rename(archive, path.join(unpacked, executable));
        await fs.promises.chmod(path.join(unpacked, executable), 0o700);
      } else if (this.platform === 'win32') {
        const extracted = path.join(stage, 'extracted');
        await fs.promises.mkdir(extracted);
        if (name === 'kiro-cli') {
          const msi = path.join(stage, 'package.msi'); await fs.promises.rename(archive, msi);
          await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$p=Start-Process msiexec.exe -ArgumentList @('/a', ('"'+$env:FOX_ARCHIVE+'"'), '/qn', ('TARGETDIR="'+$env:FOX_EXTRACT+'"')) -Wait -PassThru; exit $p.ExitCode`], { env: { ...process.env, FOX_ARCHIVE: msi, FOX_EXTRACT: extracted }, windowsHide: true, timeout: 180000 });
        } else {
          const zip = path.join(stage, 'package.zip'); await fs.promises.rename(archive, zip);
          await expandZip(zip, extracted);
        }
        const copy = async directory => { for (const item of await fs.promises.readdir(directory, { withFileTypes: true })) { const file = path.join(directory, item.name); if (item.isDirectory()) await copy(file); else if (/\.dll$/i.test(item.name) || name === 'kiro-cli' && /^kiro-cli\.exe$/i.test(item.name) || name === 'sing-box' && /^sing-box\.exe$/i.test(item.name) || name === 'codex' && /^codex(?:-[^-]+-pc-windows-msvc)?\.exe$/i.test(item.name)) await fs.promises.copyFile(file, path.join(unpacked, name === 'codex' ? 'codex.exe' : item.name)); } };
        await copy(extracted);
      } else {
        await extractBinaries(archive, unpacked, name === 'codex' || name === 'agy' ? [release.executable] : name === 'kiro-cli' ? ['kiro-cli'] : ['sing-box']);
        if (name === 'codex' || name === 'agy') await fs.promises.rename(path.join(unpacked, release.executable), path.join(unpacked, name));
      }
      await this.ensureCompanions(name, unpacked, release.version, release, this.activity[name]);
      this.activity[name].phase = '验证安装';
      await this.verify(name, unpacked, release.version);
      if (this.beforeActivate) await this.beforeActivate(name, path.join(unpacked, path.basename(this.binary(name, release.version))), release.version);
      if (systemTarget) {
        await replaceStandaloneSystemBinary(
          path.join(unpacked, path.basename(this.binary(name, release.version))),
          systemTarget,
          target => this.inUse?.(name, target),
        );
        this.systemCache.delete(name);
        await this.clearDownloads(parent, [path.basename(stage), ...(this.packageNeededForReuse(name, release.version, release.version) ? [packageName] : [])]);
        this.activity[name] = { phase: '系统更新完成', systemOperation: true };
        return;
      }
      // Recover an uncommitted directory left by an interrupted install.
      if (!previous.versions.some(v => v.version === release.version)) await fs.promises.rm(destination, { recursive: true, force: true });
      await fs.promises.rename(unpacked, destination);
      this.records[name] = { ...this.installedRecord(previous, release.version, user), versions: [...previous.versions, { version: release.version, installedAt: new Date().toISOString(), [algo]: checksum }] };
      try { this.save(); } catch (error) { this.records[name] = previous; await fs.promises.rm(destination, { recursive: true, force: true }); throw error; }
      this.prune(name);
      await this.clearDownloads(parent, [path.basename(stage), ...(this.packageNeededForReuse(name, release.version) ? [packageName] : [])]);
      this.activity[name] = { phase: '就绪', error: null };
    } finally {
      try { await fs.promises.rm(stage, { recursive: true, force: true }); }
      catch (error) { this.activity[name] = { ...this.activity[name], cleanupError: `安装包缓存清理失败：${error.message}` }; }
    }
  }
  async resolve(name, override) {
    if (override && override !== name) return override;
    if (this.uninstalls.has(name)) throw new Error('请等待卸载完成');
    const system = this.detectSystem(name);
    if (system?.binary) return system.binary;
    if (!this.records[name]?.current || !fs.existsSync(this.binary(name))) await this.start(name);
    const installed = this.detectSystem(name);
    if (installed?.binary) return installed.binary;
    if (name === 'codex') {
      if (!this.repairs.has(name)) this.repairs.set(name, this.ensureCompanions(name, path.dirname(this.binary(name)), this.records[name].current).finally(() => this.repairs.delete(name)));
      await this.repairs.get(name);
    }
    return this.binary(name);
  }
  async rollback(name, version) {
    this.check(name);
    if (this.jobs.has(name) || this.uninstalls.has(name)) throw new Error('请等待当前操作完成');
    if (!validVersion(version || '') || !this.records[name]?.versions.some(v => v.version === version)) throw new Error('请选择本地已安装版本');
    // Lock rollback against upgrades and first-use downloads too.
    const job = (async () => {
      await this.ensureCompanions(name, path.dirname(this.binary(name, version)), version);
      await this.verify(name, path.dirname(this.binary(name, version)), version);
      if (this.beforeActivate) await this.beforeActivate(name, this.binary(name, version), version);
      const old = this.records[name].current;
      this.records[name].current = version;
      try { this.save(); } catch (e) { this.records[name].current = old; throw e; }
      this.prune(name);
      const order = version.localeCompare(old, undefined, { numeric: true });
      const action = order === 0 ? '重装' : order < 0 ? '回退' : '升级';
      this.activity[name] = { phase: `已${action}，下次启动生效`, error: null };
    })().finally(() => this.jobs.delete(name));
    this.jobs.set(name, job); return job;
  }
}
