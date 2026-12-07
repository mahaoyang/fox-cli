const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const updates = require('../server/infrastructure/system/app-update.cjs');

function createDesktopUpdates({
  current, installable, userData, executable, spawn, openInstaller, quit,
  report = () => {}, log = () => {}, source = updates,
}) {
  const directory = path.join(userData, 'app-updates');
  const manifest = path.join(directory, 'pending.json');
  const disabled = path.join(directory, 'disabled');
  let enabled = !fs.existsSync(disabled);
  let inflight;
  let applying = false;
  let downloadProgress = null;
  let startupCheck;
  let retryCheck;
  let scheduled = false;
  let workspaceReady = false;

  function pending() {
    try {
      const value = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      if (!source.newer(value.version, current) || !/^fox-update-[A-Za-z0-9]+$/.test(value.folder)
        || !/^[a-f0-9]{64}$/.test(value.digest) || !Number.isSafeInteger(value.size)
        || value.size < 1 || value.size > 1024 ** 3) return null;
      return { ...value, file: path.join(directory, value.folder, 'Fox-CLI-Setup.exe') };
    } catch { return null; }
  }

  function info() {
    return {
      current,
      installable,
      autoUpdate: installable && enabled,
      pendingVersion: installable ? pending()?.version ?? null : null,
      downloadProgress,
    };
  }

  function setEnabled(value) {
    if (!installable || typeof value !== 'boolean') throw new Error('自动更新设置无效');
    fs.mkdirSync(directory, { recursive: true });
    if (value) fs.rmSync(disabled, { force: true });
    else fs.writeFileSync(disabled, '');
    enabled = value;
    if (enabled) void background();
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
    if (!installable || !enabled || applying) return;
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

  async function install() {
    if (!installable) throw new Error('请从发布页下载安装');
    if (applying) throw new Error('升级正在进行');
    applying = true;
    try {
      const value = await stage(false);
      if (!value) throw new Error('没有可校验的新版安装包');
      const error = await openInstaller(value.file);
      if (error) throw new Error(error);
      quit();
      return true;
    } finally { applying = false; }
  }

  async function applyOnStartup() {
    if (!installable) return false;
    const value = pending();
    await source.cleanupInstallers(directory, value?.folder).catch(() => {});
    if (!value) await fsp.rm(manifest, { force: true }).catch(() => {});
    if (!enabled || !value) return false;
    if (!await verified(value)) {
      await fsp.rm(manifest, { force: true }).catch(() => {});
      await removePackage(value.file);
      log('staged update failed integrity verification');
      return false;
    }
    // Consume before launching so a failed installer can reopen the old version once.
    try {
      const script = fs.readFileSync(path.join(__dirname, 'install-update.ps1'), 'utf8');
      fs.rmSync(manifest, { force: true });
      const system = process.env.SystemRoot || 'C:\\Windows';
      const child = spawn(path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
        '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64'),
      ], {
        detached: true, windowsHide: true, stdio: 'ignore',
        env: { ...process.env, FOX_UPDATE_PARENT: String(process.pid), FOX_UPDATE_INSTALLER: value.file,
          FOX_UPDATE_APP: executable, FOX_UPDATE_LOG: path.join(directory, 'install.log') },
      });
      await new Promise((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', reject);
      });
      child.unref();
      return true;
    } catch (error) {
      log(`could not start staged update: ${error.message}`);
      await removePackage(value.file);
      return false;
    }
  }

  function start() {
    if (!installable || scheduled) return;
    scheduled = true;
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

  return { info, setEnabled, applyOnStartup, start, startupReady, install };
}

module.exports = { createDesktopUpdates };
