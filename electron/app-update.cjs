const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const updates = require('../server/infrastructure/system/app-update.cjs');

const AUTO_UPDATE_INTERVAL = 7 * 24 * 60 * 60 * 1000;
// Installing takes minutes. An older record was left by a crash, and Windows may have reused its PID.
const WORKER_MAX_AGE = 30 * 60 * 1000;

function createDesktopUpdates({
  current, installable, userData, legacyDirectory, executable, spawn, quit,
  report = () => {}, log = () => {}, source = updates, now = Date.now,
}) {
  const directory = path.join(userData, 'app-updates');
  const manifest = path.join(directory, 'pending.json');
  const attempt = path.join(directory, 'attempt.json');
  const workerFile = path.join(directory, 'installing.pid');
  const resultFile = path.join(directory, 'install-result.txt');
  const disabled = path.join(directory, 'disabled');
  const installedFile = path.join(directory, 'installed.json');
  let enabled = !fs.existsSync(disabled);
  let inflight;
  let applying = false;
  let downloadProgress = null;
  let startupCheck;
  let retryCheck;
  let scheduled = false;
  let workspaceReady = false;
  const updatedAt = installable ? lastUpdated() : 0;

  // When this version was first seen, so manual installs also restart the interval.
  function lastUpdated() {
    const time = now();
    try {
      const value = JSON.parse(fs.readFileSync(installedFile, 'utf8'));
      if (value.version === current && value.at <= time) return value.at;
    } catch {}
    try {
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(installedFile, JSON.stringify({ version: current, at: time }));
    } catch (error) { log(`could not record update time: ${error.message}`); }
    return time;
  }

  function coolingDown() {
    return now() - updatedAt < AUTO_UPDATE_INTERVAL;
  }

  function pending() {
    try {
      const value = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      if (!source.newer(value.version, current) || !/^fox-update-[A-Za-z0-9]+$/.test(value.folder)
        || !/^[a-f0-9]{64}$/.test(value.digest) || !Number.isSafeInteger(value.size)
        || value.size < 1 || value.size > 1024 ** 3) return null;
      return { ...value, file: path.join(directory, value.folder, 'Fox-CLI-Setup.exe') };
    } catch { return null; }
  }

  function attempted(value) {
    try { return JSON.parse(fs.readFileSync(attempt, 'utf8')).folder === value?.folder; }
    catch { return false; }
  }

  function workerRunning() {
    try {
      if (Date.now() - fs.statSync(workerFile).mtimeMs > WORKER_MAX_AGE) return false;
      const pid = Number(fs.readFileSync(workerFile, 'utf8'));
      if (!Number.isSafeInteger(pid) || pid < 1) return false;
      process.kill(pid, 0);
      return true;
    } catch { return false; }
  }

  function installFailure(value) {
    if (!attempted(value)) return null;
    try { return fs.readFileSync(resultFile, 'utf8').trim() || '上次安装未完成，可手动重试'; }
    catch { return '上次安装未完成，可手动重试'; }
  }

  function info() {
    const value = installable ? pending() : null;
    return {
      current,
      installable,
      autoUpdate: installable && enabled,
      pendingVersion: value?.version ?? null,
      installFailure: installFailure(value),
      downloadProgress,
    };
  }

  function setEnabled(value) {
    if (!installable || typeof value !== 'boolean') throw new Error('自动更新设置无效');
    fs.mkdirSync(directory, { recursive: true });
    if (value) fs.rmSync(disabled, { force: true });
    else fs.writeFileSync(disabled, '');
    enabled = value;
    if (enabled) {
      if (inflight?.controller.signal.aborted) void inflight.task.catch(() => {}).then(background);
      else void background();
    }
    else {
      clearTimeout(retryCheck);
      if (inflight?.automatic) inflight.controller.abort();
    }
    return info();
  }

  async function removePackage(file) {
    await fsp.rm(path.dirname(file), { force: true, recursive: true }).catch(() => {});
  }

  async function verified(value) {
    if (!value) return false;
    try {
      const stat = await fsp.lstat(value.file);
      const real = await fsp.realpath(value.file);
      if (!stat.isFile() || stat.size !== value.size || path.relative(await fsp.realpath(directory), real) !== path.join(value.folder, 'Fox-CLI-Setup.exe')) return false;
      const hash = createHash('sha256');
      for await (const chunk of fs.createReadStream(value.file)) hash.update(chunk);
      return hash.digest('hex') === value.digest;
    } catch { return false; }
  }

  function stage(automatic) {
    if (inflight) {
      if (!automatic) {
        if (inflight.controller.signal.aborted) return inflight.task.catch(() => {}).then(() => stage(false));
        inflight.automatic = false;
      }
      return inflight.task;
    }
    const controller = new AbortController();
    const signal = controller.signal;
    const task = (async () => {
      const release = await source.checkUpdate(current, undefined, signal);
      signal.throwIfAborted();
      if (!release.published) return null;
      let previous = pending();
      if (previous && (!release.available || previous.version !== release.latest
        || (release.installer && previous.digest !== release.installer.digest))) {
        fs.rmSync(manifest, { force: true });
        await removePackage(previous.file);
        previous = null;
        try { report(info()); } catch {}
      }
      if (release.installer || !release.available) {
        await source.cleanupPartialDownloads(directory, release.available ? release.installer : null);
      }
      if (!release.available || !release.installer) return null;
      if (previous?.version === release.latest && previous.digest === release.installer.digest && await verified(previous)) return previous;
      let lastPercent = -1;
      const onProgress = progress => {
        if (progress.percent === lastPercent) return;
        lastPercent = progress.percent;
        downloadProgress = progress;
        try { report(info()); } catch {}
      };
      const file = await source.downloadInstaller(release.installer, directory, undefined, signal, onProgress);
      const value = { folder: path.basename(path.dirname(file)), version: release.latest, digest: release.installer.digest, size: release.installer.size };
      try {
        signal.throwIfAborted();
        await fsp.writeFile(manifest + '.tmp', JSON.stringify(value));
        signal.throwIfAborted();
        // Publish the manifest synchronously after the cancellation check.
        fs.renameSync(manifest + '.tmp', manifest);
      } catch (error) {
        await fsp.rm(manifest + '.tmp', { force: true }).catch(() => {});
        await removePackage(file);
        throw error;
      }
      if (previous) await removePackage(previous.file);
      downloadProgress = null;
      try { report(info()); } catch {}
      return { ...value, file };
    })().finally(() => {
      inflight = null;
      if (downloadProgress) {
        downloadProgress = null;
        try { report(info()); } catch {}
      }
    });
    inflight = { task, controller, automatic };
    return task;
  }

  async function background() {
    if (!installable || !enabled || applying || coolingDown()) return;
    clearTimeout(retryCheck);
    try { await stage(true); }
    catch (error) {
      if (!enabled || error.name === 'AbortError') return;
      log(`background update: ${error.message}`);
      clearTimeout(retryCheck);
      retryCheck = setTimeout(background, 5 * 60 * 1000);
      retryCheck.unref();
    }
  }

  async function launch(value) {
    const script = fs.readFileSync(path.join(__dirname, 'install-update.ps1'), 'utf8');
    fs.rmSync(resultFile, { force: true });
    fs.writeFileSync(attempt, JSON.stringify({ folder: value.folder }));
    let helperLog;
    try {
      helperLog = fs.openSync(path.join(directory, 'helper.log'), 'w');
      const system = process.env.SystemRoot || 'C:\\Windows';
      const powershell = path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const worker = Buffer.from(script, 'utf16le').toString('base64');
      // Launch the worker independently of the Electron process's console and stdio.
      const bootstrap = `
        $ErrorActionPreference = 'Stop'
        $worker = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -WindowStyle Hidden -PassThru -ArgumentList '-NoProfile', '-NonInteractive', '-EncodedCommand', '${worker}'
        [IO.File]::WriteAllText($env:FOX_UPDATE_WORKER, [string]$worker.Id)
      `;
      const child = spawn(powershell, [
        '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(bootstrap, 'utf16le').toString('base64'),
      ], {
        cwd: directory, windowsHide: true, stdio: ['ignore', helperLog, helperLog],
        env: { ...process.env, FOX_UPDATE_PARENT: String(process.pid), FOX_UPDATE_INSTALLER: value.file,
          FOX_UPDATE_APP: executable, FOX_UPDATE_LOG: path.join(directory, 'install.log'), FOX_UPDATE_RESULT: resultFile, FOX_UPDATE_WORKER: workerFile },
      });
      await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', code => {
          if (code === 0 && workerRunning()) resolve();
          else reject(new Error(`安装助手未启动（${code ?? '无退出码'}）`));
        });
      });
      log(`handed off update ${value.version}`);
      return true;
    } catch (error) {
      fs.writeFileSync(resultFile, `无法启动安装器：${error.message}`);
      throw error;
    } finally {
      if (helperLog !== undefined) fs.closeSync(helperLog);
    }
  }

  async function install() {
    if (!installable) throw new Error('请从发布页下载安装');
    if (applying || workerRunning()) throw new Error('升级正在进行');
    applying = true;
    try {
      let value;
      // Join any current check and take ownership of its download before the automatic switch can cancel it.
      try { value = await stage(false); }
      catch (error) {
        // Offline: the package already downloaded is still installable.
        value = pending();
        if (!await verified(value)) throw error;
      }
      if (!value) throw new Error('没有可校验的新版安装包');
      await launch(value);
      quit();
      return true;
    } catch (error) {
      applying = false;
      throw error;
    }
  }

  async function applyPending() {
    if (!installable || !enabled || applying || inflight || coolingDown()) return false;
    const value = pending();
    if (!value || attempted(value)) return false;
    applying = true;
    let launched = false;
    try {
      if (!await verified(value)) {
        await fsp.rm(manifest, { force: true }).catch(() => {});
        await removePackage(value.file);
        log('staged update failed integrity verification');
        return false;
      }
      if (!enabled) return false;
      launched = await launch(value);
      return launched;
    } catch (error) {
      log(`could not start staged update: ${error.message}`);
      return false;
    } finally {
      if (!launched) applying = false;
    }
  }

  async function applyOnStartup() {
    if (!installable) return false;
    const value = pending();
    // The installer reopens the app before its worker exits; the new version has nothing pending.
    if (value && workerRunning()) return true;
    await source.cleanupInstallers(directory, value?.folder).catch(() => {});
    if (!value) {
      await Promise.all([manifest, attempt, resultFile, workerFile].map(file => fsp.rm(file, { force: true }).catch(() => {})));
    }
    return applyPending();
  }

  function start() {
    if (!installable || scheduled) return;
    scheduled = true;
    if (legacyDirectory) void source.cleanupInstallers(legacyDirectory).catch(error => log(`legacy update cleanup: ${error.message}`));
    startupCheck = setTimeout(runStartupCheck, 20000);
    startupCheck.unref();
    setInterval(background, 6 * 60 * 60 * 1000).unref();
  }

  function runStartupCheck() {
    startupCheck = null;
    void background();
  }

  function startupReady() {
    start();
    if (workspaceReady || !startupCheck) return;
    workspaceReady = true;
    clearTimeout(startupCheck);
    startupCheck = setTimeout(runStartupCheck, 1000);
    startupCheck.unref();
  }

  return { info, check: () => source.checkUpdate(current), setEnabled, applyOnStartup, applyPending, start, startupReady, install };
}

module.exports = { createDesktopUpdates };
