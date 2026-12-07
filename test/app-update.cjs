const assert = require('node:assert/strict');
const { checkUpdate, newer, downloadInstaller, cleanupInstallers } = require('../server/infrastructure/system/app-update.cjs');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter, once } = require('node:events');
const { mock: testMock } = require('node:test');
const { createDesktopUpdates } = require('../electron/app-update.cjs');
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
    assert.equal(await cleanupInstallers(path.join(directory, 'missing')), 0);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-desktop-update-test-'));
  try {
    const events = new EventEmitter();
    let launches = 0;
    const config = {
      current: '0.2.0', installable: true, userData, executable: 'Fox CLI.exe',
      report: status => events.emit('status', status),
      spawn(_command, args, options) {
        launches++;
        assert.equal(args[2], '-EncodedCommand');
        assert.ok(Buffer.from(args[3], 'base64').toString('utf16le').includes("'/S', '--updated'"));
        assert.equal(options.env.FOX_UPDATE_APP, 'Fox CLI.exe');
        assert.ok(options.detached);
        const child = new EventEmitter();
        child.unref = () => {};
        process.nextTick(() => child.emit('spawn'));
        return child;
      },
      source: {
        newer, cleanupInstallers,
        checkUpdate: async () => release,
        downloadInstaller: (installer, directory, _request, signal) => downloadInstaller(installer, directory, async () => new Response(data), signal),
      },
    };
    let desktop = createDesktopUpdates(config);
    assert.equal(desktop.info().autoUpdate, true);
    assert.equal(await desktop.applyOnStartup(), false);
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
    assert.equal(await createDesktopUpdates(config).applyOnStartup(), false, 'staging is consumed before handing off');

    const restaged = once(events, 'status');
    const restored = createDesktopUpdates(config);
    restored.setEnabled(true);
    await restaged;
    const folder = path.join(userData, 'app-updates');
    const manifest = JSON.parse(await fs.readFile(path.join(folder, 'pending.json'), 'utf8'));
    await fs.writeFile(path.join(folder, manifest.folder, 'Fox-CLI-Setup.exe'), Buffer.alloc(data.length));
    assert.equal(await createDesktopUpdates(config).applyOnStartup(), false, 'tampered installer never launches');
    assert.equal(launches, 1);

    const checking = once(events, 'checking');
    const cancellable = createDesktopUpdates({ ...config, source: {
      ...config.source,
      checkUpdate: async (_current, _request, signal) => {
        events.emit('checking', signal);
        await once(signal, 'abort').catch(() => {});
        signal.throwIfAborted();
      },
    } });
    cancellable.setEnabled(true);
    const [signal] = await checking;
    cancellable.setEnabled(false);
    assert.equal(signal.aborted, true, 'disabling automatic updates cancels an ongoing check');
    await fs.rm(path.join(folder, 'disabled'));

    testMock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    try {
      let checks = 0;
      let finishCheck;
      const scheduled = createDesktopUpdates({ ...config, source: {
        ...config.source,
        checkUpdate: () => { checks++; return new Promise(resolve => { finishCheck = resolve; }); },
      } });
      scheduled.start();
      testMock.timers.tick(5000);
      assert.equal(checks, 0, 'workspace startup takes priority');
      scheduled.startupReady();
      scheduled.startupReady();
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
