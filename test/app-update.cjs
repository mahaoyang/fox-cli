const assert = require('node:assert/strict');
const { checkUpdate, newer, downloadInstaller, cleanupInstallers, cleanupPartialDownloads } = require('../server/infrastructure/system/app-update.cjs');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter, once } = require('node:events');
const { mock: testMock } = require('node:test');
const { createDesktopUpdates } = require('../electron/app-update.cjs');
const { createUpdateIpc } = require('../electron/update-ipc.cjs');

const handlers = new Map();
const sender = {};
let origin;
createUpdateIpc({
  app: { getVersion: () => '0.2.0', getPath: () => os.tmpdir(), isPackaged: false },
  ipcMain: { on() {}, handle: (name, handler) => handlers.set(name, handler) },
  currentWindow: () => ({ webContents: sender }),
  currentOrigin: () => origin,
});
const readInfo = handlers.get('update:info');
assert.throws(() => handlers.get('update:syncTime')({ sender, senderFrame: {} }), /无效请求/);
const frame = { url: 'http://127.0.0.1:4177/' };
assert.throws(() => readInfo({ sender, senderFrame: frame }), /无效请求/);
origin = 'http://127.0.0.1:4177';
assert.equal(readInfo({ sender, senderFrame: frame }).current, '0.2.0');
assert.throws(() => readInfo({ sender: {}, senderFrame: frame }), /无效请求/);
assert.throws(() => readInfo({ sender, senderFrame: { url: origin + '/other' } }), /无效请求/);

(async () => {
  assert(newer('v0.10.0', '0.2.0'));
  assert(!newer('v0.2.0', '0.2.0'));
  assert(!newer('v0.1.9', '0.2.0'));
  assert(!newer('v1.0.0-beta', '0.2.0'));
  const data = Buffer.from('test installer');
  const digest = createHash('sha256').update(data).digest('hex');
  const asset = { state: 'uploaded', name: 'Fox CLI Setup 0.3.0.exe', browser_download_url: 'https://github.com/mahaoyang/fox-cli/releases/download/v0.3.0/setup.exe', digest: 'sha256:' + digest, size: data.length };
  const mock = async () => ({ ok: true, json: async () => ({ tag_name: 'v0.3.0', assets: [asset] }) });
  const release = await checkUpdate('0.2.0', mock);
  assert(release.available); assert.equal(release.installer.digest, digest);
  asset.browser_download_url = 'https://malicious.example/setup.exe';
  assert.equal((await checkUpdate('0.2.0', mock)).installer, null);
  asset.browser_download_url = 'https://github.com/mahaoyang/fox-cli/releases/download/v0.3.0/setup.exe';
  delete asset.digest;
  assert.equal((await checkUpdate('0.2.0', mock)).installer, null);
  assert.equal((await checkUpdate('0.2.0', async () => ({ status: 404 }))).published, false);
  await assert.rejects(checkUpdate('0.2.0', async () => ({ status: 403 })), /403/);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-update-test-'));
  try {
    const request = async () => new Response(data);
    const file = await downloadInstaller(release.installer, directory, request);
    assert.deepEqual(await fs.readFile(file), data);
    await assert.rejects(downloadInstaller({ ...release.installer, digest: '0'.repeat(64) }, directory, request), /校验失败/);
    await assert.rejects(downloadInstaller({ ...release.installer, size: 1 }, directory, request), /校验失败/);
    assert.equal((await fs.readdir(directory)).length, 1);
    assert.equal(await cleanupInstallers(directory), 1);
    assert.equal((await fs.readdir(directory)).length, 0);
    const partial = path.join(directory, `partial-${digest}-${data.length}.part`);
    await assert.rejects(downloadInstaller(release.installer, directory, async () => new Response(data.subarray(0, 4))), /下载未完成/);
    assert.deepEqual(await fs.readFile(partial), data.subarray(0, 4));
    const continued = await downloadInstaller(release.installer, directory, async (_url, options) => {
      assert.equal(options.headers.Range, 'bytes=4-');
      return new Response(data.subarray(4), { status: 206, headers: { 'Content-Range': `bytes 4-${data.length - 1}/${data.length}` } });
    });
    assert.deepEqual(await fs.readFile(continued), data);
    await assert.rejects(fs.stat(partial), { code: 'ENOENT' });
    await fs.writeFile(partial, Buffer.from('junk'));
    const restarted = await downloadInstaller(release.installer, directory, async (_url, options) => {
      assert.equal(options.headers.Range, 'bytes=4-');
      return new Response(data);
    });
    assert.deepEqual(await fs.readFile(restarted), data, 'HTTP 200 replaces the partial file');
    await fs.writeFile(partial, data.subarray(0, 4));
    await cleanupPartialDownloads(directory, release.installer);
    assert.deepEqual(await fs.readFile(partial), data.subarray(0, 4));
    await cleanupPartialDownloads(directory, { ...release.installer, digest: '1'.repeat(64) });
    await assert.rejects(fs.stat(partial), { code: 'ENOENT' });
    assert.equal(await cleanupInstallers(path.join(directory, 'missing')), 0);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-desktop-update-test-'));
  try {
    const events = new EventEmitter();
    let launches = 0;
    let time = Date.now();
    const week = 7 * 24 * 60 * 60 * 1000;
    const config = {
      current: '0.2.0', installable: true, userData, executable: 'Fox CLI.exe', now: () => time,
      report: status => events.emit('status', status),
      spawn(_command, args, options) {
        launches++;
        assert.equal(args[2], '-EncodedCommand');
        const bootstrap = Buffer.from(args[3], 'base64').toString('utf16le');
        assert.match(bootstrap, /Start-Process/);
        const encoded = bootstrap.match(/'-EncodedCommand', '([^']+)'/)[1];
        assert.ok(Buffer.from(encoded, 'base64').toString('utf16le').includes("-ArgumentList '--updated' -PassThru"));
        assert.equal(options.env.FOX_UPDATE_APP, 'Fox CLI.exe');
        assert.equal(options.detached, undefined);
        assert.equal(options.windowsHide, true);
        const child = new EventEmitter();
        require('node:fs').writeFileSync(options.env.FOX_UPDATE_WORKER, String(process.pid));
        process.nextTick(() => child.emit('exit', 0));
        return child;
      },
      source: {
        newer, cleanupInstallers, cleanupPartialDownloads,
        checkUpdate: async () => release,
        downloadInstaller: (installer, directory, _request, signal) => downloadInstaller(installer, directory, async () => new Response(data), signal),
      },
    };
    let desktop = createDesktopUpdates(config);
    assert.equal(desktop.info().autoUpdate, true);
    assert.equal(await desktop.applyOnStartup(), false);
    time += week - 1;
    const early = createDesktopUpdates({ ...config, source: {
      ...config.source, checkUpdate: () => assert.fail('no automatic download within 7 days of the last update'),
    } });
    early.setEnabled(true);
    time += 1;
    const staged = once(events, 'status');
    desktop.setEnabled(true);
    assert.equal((await staged)[0].pendingVersion, '0.3.0');
    assert.equal(launches, 0, 'background update only stages the installer');
    desktop.setEnabled(false);
    desktop = createDesktopUpdates(config);
    assert.equal(desktop.info().autoUpdate, false);
    assert.equal(await desktop.applyOnStartup(), false, 'disabled setting persists and blocks staged installation');
    await fs.rm(path.join(userData, 'app-updates', 'disabled'));
    const restarted = createDesktopUpdates(config);
    assert.equal(await restarted.applyOnStartup(), true);
    assert.equal(launches, 1);
    assert.equal(await createDesktopUpdates(config).applyOnStartup(), true, 'old version stays closed while installing');
    const workerPid = path.join(userData, 'app-updates', 'installing.pid');
    const stale = new Date(Date.now() - 60 * 60 * 1000);
    await fs.utimes(workerPid, stale, stale);
    assert.equal(await createDesktopUpdates(config).applyOnStartup(), false, 'a stale worker record with a reused PID cannot keep the app closed');
    await fs.utimes(workerPid, new Date(), new Date());
    const reopened = createDesktopUpdates({ ...config, current: '0.3.0' });
    const manifestFile = path.join(userData, 'app-updates', 'pending.json');
    const kept = await fs.readFile(manifestFile);
    const keptFolder = path.join(userData, 'app-updates', JSON.parse(kept).folder);
    const keptInstaller = await fs.readFile(path.join(keptFolder, 'Fox-CLI-Setup.exe'));
    const keptAttempt = await fs.readFile(path.join(userData, 'app-updates', 'attempt.json'));
    assert.equal(await reopened.applyOnStartup(), false, 'new version opens while the worker is still exiting');
    // Restore the staged package that the new version cleaned up.
    await fs.mkdir(keptFolder, { recursive: true });
    await fs.writeFile(path.join(keptFolder, 'Fox-CLI-Setup.exe'), keptInstaller);
    await fs.writeFile(manifestFile, kept);
    await fs.writeFile(path.join(userData, 'app-updates', 'attempt.json'), keptAttempt);
    await fs.rm(path.join(userData, 'app-updates', 'installing.pid'), { force: true });
    const failedInstall = createDesktopUpdates(config);
    time += week;
    assert.equal(await failedInstall.applyOnStartup(), false, 'failed handoff is not retried in a restart loop');
    assert.equal(failedInstall.info().pendingVersion, '0.3.0', 'failed handoff keeps the verified package');
    assert.ok(failedInstall.info().installFailure);
    let quits = 0;
    const manual = createDesktopUpdates({
      ...config, quit: () => quits++,
      source: { ...config.source, checkUpdate: async () => { throw new Error('offline'); } },
    });
    assert.equal(await manual.install(), true);
    assert.equal(launches, 2);
    assert.equal(quits, 1);

    await fs.rm(path.join(userData, 'app-updates', 'installing.pid'));
    const restored = createDesktopUpdates(config);
    await fs.rm(path.join(userData, 'app-updates', 'attempt.json'));
    const folder = path.join(userData, 'app-updates');
    const manifest = JSON.parse(await fs.readFile(path.join(folder, 'pending.json'), 'utf8'));
    await fs.writeFile(path.join(folder, manifest.folder, 'Fox-CLI-Setup.exe'), Buffer.alloc(data.length));
    assert.equal(await createDesktopUpdates(config).applyOnStartup(), false, 'tampered installer never launches');
    assert.equal(launches, 2);

    const obsoleteStatus = once(events, 'status');
    restored.setEnabled(true);
    await obsoleteStatus;
    const obsolete = JSON.parse(await fs.readFile(path.join(folder, 'pending.json'), 'utf8'));
    const obsoletePart = path.join(folder, `partial-${'1'.repeat(64)}-${data.length}.part`);
    await fs.writeFile(obsoletePart, data.subarray(0, 4));
    const replaced = once(events, 'status');
    let finishReleaseCheck;
    const releaseCheck = new Promise(resolve => { finishReleaseCheck = resolve; });
    let releaseChecks = 0;
    const latest = createDesktopUpdates({ ...config, quit: () => quits++, source: {
      ...config.source,
      checkUpdate: () => { releaseChecks++; return releaseCheck; },
      downloadInstaller: async (...args) => {
        await assert.rejects(fs.stat(path.join(folder, obsolete.folder)), { code: 'ENOENT' });
        await assert.rejects(fs.stat(obsoletePart), { code: 'ENOENT' });
        return config.source.downloadInstaller(...args);
      },
    } });
    latest.setEnabled(true);
    const manualDuringCheck = latest.install();
    latest.setEnabled(false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(launches, 2, 'manual install waits while background staging can remove the saved package');
    finishReleaseCheck({ ...release, latest: '0.4.0' });
    assert.equal((await replaced)[0].pendingVersion, null, 'the old installer stops being eligible immediately');
    const replacement = once(events, 'status');
    assert.equal((await replacement)[0].pendingVersion, '0.4.0');
    assert.equal(await manualDuringCheck, true, 'disabling auto updates leaves the manual install running');
    assert.equal(releaseChecks, 1, 'manual install reuses the in-flight release check');
    const installed = JSON.parse(await fs.readFile(path.join(folder, 'attempt.json'), 'utf8'));
    const updated = JSON.parse(await fs.readFile(path.join(folder, 'pending.json'), 'utf8'));
    assert.equal(installed.folder, updated.folder);
    assert.equal(quits, 2);
    await fs.rm(path.join(folder, 'installing.pid'));

    const checking = once(events, 'checking');
    let attempts = 0;
    const cancellable = createDesktopUpdates({ ...config, source: {
      ...config.source,
      checkUpdate: async (_current, _request, signal) => {
        attempts++;
        events.emit('checking', signal);
        if (attempts > 1) return { published: false };
        await once(signal, 'abort').catch(() => {});
        signal.throwIfAborted();
      },
    } });
    cancellable.setEnabled(true);
    const [signal] = await checking;
    cancellable.setEnabled(false);
    assert.equal(signal.aborted, true, 'disabling automatic updates cancels an ongoing check');
    const resumed = once(events, 'checking');
    cancellable.setEnabled(true);
    const [newSignal] = await resumed;
    assert.equal(newSignal.aborted, false, 're-enabling while cancellation settles starts a fresh check');

    testMock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    try {
      let checks = 0;
      const cleanups = [];
      const legacyDirectory = path.join(userData, 'old-update-cache');
      let finishCheck;
      const scheduled = createDesktopUpdates({ ...config, legacyDirectory, source: {
        ...config.source,
        cleanupInstallers: async directory => { cleanups.push(directory); throw new Error('cache locked'); },
        checkUpdate: () => { checks++; return new Promise(resolve => { finishCheck = resolve; }); },
      } });
      scheduled.start();
      testMock.timers.tick(5000);
      assert.equal(checks, 0, 'workspace startup takes priority');
      scheduled.startupReady();
      scheduled.startupReady();
      assert.deepEqual(cleanups, [legacyDirectory], 'legacy cleanup runs once without blocking startup');
      testMock.timers.tick(999);
      assert.equal(checks, 0);
      testMock.timers.tick(1);
      assert.equal(checks, 1, 'startup check runs once');
      assert.equal(scheduled.info().autoUpdate, true, 'a stalled request does not block local update state');
      testMock.timers.tick(6 * 60 * 60 * 1000);
      assert.equal(checks, 1, 'periodic check does not overlap a pending request');
      finishCheck({ available: false });
      await new Promise(resolve => setImmediate(resolve));
      testMock.timers.tick(6 * 60 * 60 * 1000);
      assert.equal(checks, 2, 'periodic checks resume');
      finishCheck({ available: false });

      const connecting = once(events, 'connecting');
      const stalled = downloadInstaller(release.installer, userData, async (_url, { signal }) => {
        events.emit('connecting');
        await once(signal, 'abort');
        signal.throwIfAborted();
      });
      const timedOut = assert.rejects(stalled, /下载超时/);
      await connecting;
      testMock.timers.tick(30000);
      await timedOut;
    } finally { testMock.timers.reset(); }
  } finally { await fs.rm(userData, { recursive: true, force: true }); }
  console.log('app-update: passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
