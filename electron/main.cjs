const { app, BrowserWindow, Tray, ipcMain, dialog, shell, Menu, nativeTheme, nativeImage } = require('electron');
const { createUpdateIpc } = require('./update-ipc.cjs');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
let backend, window, tray, origin, accessToken, quitting = false, runtimeInfo, windowRevealed = false;
const startedAt = performance.now();
const logStartup = message => {
  const file = path.join(app.getPath('userData'), 'startup.log');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${new Date().toISOString()} +${Math.round(performance.now() - startedAt)}ms ${message}\n`);
};
const themeFile = () => path.join(app.getPath('userData'), 'theme.json');
const themePolicy = require('../shared/theme-policy.cjs');
let themePreference = null, backgroundMaterial = 'acrylic', backgroundOpacity = 80;
try {
  const savedTheme = JSON.parse(fs.readFileSync(themeFile(), 'utf8'));
  themePreference = themePolicy.preference(savedTheme.tone);
  backgroundMaterial = themePolicy.material(savedTheme.material);
  backgroundOpacity = themePolicy.opacity(savedTheme.opacity);
} catch {}
const currentTone = () => themePolicy.resolve(themePreference, nativeTheme.shouldUseDarkColors);
const saveThemeState = () => {
  try {
    fs.mkdirSync(path.dirname(themeFile()), { recursive: true });
    fs.writeFileSync(themeFile(), JSON.stringify({ tone: themePreference, material: backgroundMaterial, opacity: backgroundOpacity }));
  } catch (error) { logStartup(`theme save failed: ${error.message}`); }
};
const applyWindowAppearance = (tone = currentTone()) => {
  nativeTheme.themeSource = themePreference || 'system';
  if (!window || window.isDestroyed()) return;
  if (process.platform === 'win32' && backgroundMaterial !== 'none') {
    window.setBackgroundColor('#00000000');
    window.setBackgroundMaterial(backgroundMaterial);
  } else {
    if (process.platform === 'win32') window.setBackgroundMaterial('none');
    window.setBackgroundColor(themePolicy.background(tone));
  }
};
const runtimeFile = () => path.join(app.getPath('userData'), 'runtime.json');
let desktopUpdates;
async function showMainWindow() {
  if (quitting || !window || window.isDestroyed()) return;
  if (windowRevealed && !window.isVisible() && await desktopUpdates?.applyPending()) { app.quit(); return; }
  if (quitting || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}
let stoppingBackgroundWork = false;
async function quitAndStopBackgroundWork() {
  if (quitting || stoppingBackgroundWork || !origin || !accessToken) return;
  stoppingBackgroundWork = true;
  try {
    const response = await fetch(origin + '/api/background-work/prepare-shutdown', {
      method: 'POST', headers: { 'X-Fox-Token': accessToken, 'Content-Type': 'application/json' },
      body: '{}', signal: AbortSignal.timeout(10000),
    });
    const result = await response.json();
    if (!response.ok || result.remaining !== 0) {
      throw new Error(result.remaining ? `还有 ${result.remaining} 个后台任务未确认停止。` : '后台任务宿主未确认停止。');
    }
    app.quit();
  } catch (error) {
    dialog.showErrorBox('Fox CLI 仍在运行', error.message);
  } finally { stoppingBackgroundWork = false; }
}
function createTray(iconPath) {
  if (tray) return;
  const image = nativeImage.createFromPath(iconPath);
  if (image.isEmpty()) {
    logStartup(`tray icon unavailable: ${iconPath}`);
    return;
  }
  tray = new Tray(image.resize({ width: 16, height: 16 }));
  tray.setToolTip('Fox CLI');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 Fox CLI', click: showMainWindow },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() },
    { label: '退出并停止后台任务', click: quitAndStopBackgroundWork }
  ]));
  tray.on('click', showMainWindow);
  tray.on('double-click', showMainWindow);
}
function destroyTray() {
  if (!tray) return;
  tray.destroy();
  tray = null;
}
async function startBackend() {
  Menu.setApplicationMenu(null);
  const root = app.isPackaged ? path.join(process.resourcesPath, 'backend') : path.resolve(__dirname, '..');
  nativeTheme.themeSource = themePreference || 'system';
  const useGlass = process.platform === 'win32' && backgroundMaterial !== 'none';
  // The window stays hidden until the application chrome reports ready (see window:chrome-ready).
  window = new BrowserWindow({
    show: false, frame: false, autoHideMenuBar: true, width: 1280, height: 850, minWidth: 620, minHeight: 480,
    backgroundColor: useGlass ? '#00000000' : themePolicy.background(currentTone()),
    ...(useGlass ? { backgroundMaterial } : {}),
    icon: nativeImage.createFromPath(path.join(root, 'public', 'fox.png')).resize({ width: 256, height: 256 }),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, partition: 'persist:fox-cli' }
  });
  createTray(path.join(root, 'public', 'fox.png'));
  window.on('close', event => {
    if (quitting) return;
    event.preventDefault();
    window.hide();
  });
  window.removeMenu();
  const sendWindowState = () => {
    if (!window.isDestroyed()) window.webContents.send('window:state', { maximized: window.isMaximized() });
  };
  window.on('maximize', sendWindowState);
  window.on('unmaximize', sendWindowState);
  window.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//i.test(url)) void shell.openExternal(url); return { action: 'deny' }; });
  window.webContents.on('will-navigate', (event, url) => {
    if (origin && new URL(url).origin !== origin) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    }
  });
  let launch = { command: process.execPath, args: [path.join(root, 'server.mjs')] };
  if (process.platform === 'win32') {
    const { discoverWsl, chooseRuntime, wslLaunch } = require('./runtime.cjs');
    logStartup('runtime detection started');
    const detected = await discoverWsl();
    logStartup('runtime detection finished');
    let saved; try { saved = JSON.parse(fs.readFileSync(runtimeFile(), 'utf8')); } catch {}
    runtimeInfo = { ...chooseRuntime(saved, detected.distros), distros: detected.distros };
    if (runtimeInfo.mode === 'wsl') {
      try { launch = await wslLaunch(root, runtimeInfo, detected.executable); }
      catch (error) { throw new Error(`WSL 后端启动失败：${error.message}`); }
    }
    if (!saved) { fs.mkdirSync(path.dirname(runtimeFile()), { recursive: true }); fs.writeFileSync(runtimeFile(), JSON.stringify({mode:runtimeInfo.mode,distro:runtimeInfo.distro})); }
  } else runtimeInfo = { mode: 'native', distro: null, distros: [], notice: '' };
  if (quitting || window.isDestroyed()) return;
  logStartup(`runtime=${runtimeInfo.mode} distro=${runtimeInfo.distro || '-'} command=${launch.command} args=${JSON.stringify(launch.args)}`);
  backend = spawn(launch.command, launch.args, {
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', HOST: '127.0.0.1', PORT: runtimeInfo.mode === 'native' ? '0' : '41877', FOX_DESKTOP: '1' }
  });
  let errors = '';
  backend.stderr.on('data', data => { errors = (errors + data).slice(-8000); });
  let ready = false;
  backend.on('exit', () => { if (ready && !quitting) { dialog.showErrorBox('后端已退出', errors || '请重新打开 Fox CLI。'); app.quit(); } });
  const port = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('后端启动超时，请检查数据目录权限。')), 30000);
    backend.once('error', error => { clearTimeout(timer); reject(error); });
    backend.once('exit', () => { clearTimeout(timer); reject(new Error(errors || '后端启动失败')); });
    backend.stdout.on('data', data => { output += data; const match = output.match(/FOX_READY:(\d+):([a-f0-9]{64})/); if (match) { clearTimeout(timer); accessToken = match[2]; resolve(Number(match[1])); } });
  });
  ready = true;
  logStartup(`ready port=${port}`);
  origin = `http://127.0.0.1:${port}`;
  if (quitting || window.isDestroyed()) return;
  const contents = window.webContents;
  const channelDownloads = new Map();
  const cancelledChannelDownloads = new Set();
  contents.session.on('will-download', (_event, item, owner) => {
    if (owner !== contents) return;
    const url = new URL(item.getURL());
    const id = url.searchParams.get('downloadId');
    if (url.origin !== origin || url.pathname !== '/api/channels/bundle/export' || !id) return;
    if (cancelledChannelDownloads.delete(id)) {
      item.cancel();
      return;
    }
    channelDownloads.set(id, item);
    const report = state => {
      if (contents.isDestroyed()) return;
      contents.send('channels:download-progress', { id, state, received: item.getReceivedBytes(), total: item.getTotalBytes() });
    };
    report('progressing');
    item.on('updated', () => report('progressing'));
    item.once('done', (_event, state) => {
      channelDownloads.delete(id);
      report(state);
    });
  });
  ipcMain.on('channels:cancel-download', (event, id) => {
    if (event.sender !== contents || typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) return;
    const item = channelDownloads.get(id);
    if (item) item.cancel();
    else {
      cancelledChannelDownloads.add(id);
      setTimeout(() => cancelledChannelDownloads.delete(id), 30_000).unref();
    }
  });

  window.webContents.session.webRequest.onBeforeSendHeaders((details, callback) => {
    if (new URL(details.url).origin === origin) details.requestHeaders['X-Fox-Token'] = accessToken;
    callback({ requestHeaders: details.requestHeaders });
  });
  await window.loadURL(origin);
  logStartup('interface loaded');
  // Fallback: if the renderer never reports chrome-ready, still open the window on launch.
  revealWindowOnce('loaded');
}
function revealWindowOnce(reason) {
  if (windowRevealed || quitting || !window || window.isDestroyed()) return;
  windowRevealed = true;
  window.show();
  logStartup(`window shown (${reason})`);
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', showMainWindow);
  ipcMain.on('window:chrome-ready', event => {
    if (event.sender !== window?.webContents) return;
    revealWindowOnce('chrome-ready');
  });
  ipcMain.handle('window:state', event => {
    if (event.sender !== window?.webContents) throw new Error('无效请求');
    return { maximized: window.isMaximized() };
  });
  ipcMain.on('window:action', (event, action) => {
    if (event.sender !== window?.webContents || window.isDestroyed()) return;
    if (action === 'minimize') window.minimize();
    else if (action === 'maximize') window.isMaximized() ? window.unmaximize() : window.maximize();
    else if (action === 'close') window.close();
  });
  desktopUpdates = createUpdateIpc({ app, ipcMain, currentWindow: () => window, currentOrigin: () => origin, spawn, log: logStartup });
  ipcMain.handle('runtime:get', event => {
    if (event.sender !== window?.webContents) throw new Error('无效请求');
    return { ...runtimeInfo, supported: process.platform === 'win32' };
  });
  ipcMain.handle('runtime:set', (event, value) => {
    if (event.sender !== window?.webContents || process.platform !== 'win32') throw new Error('无效请求');
    if (!['wsl','native'].includes(value?.mode)) throw new Error('运行模式无效');
    if (value.mode === 'wsl' && !runtimeInfo.distros.includes(value.distro)) throw new Error('请选择可用的 WSL 发行版');
    fs.mkdirSync(path.dirname(runtimeFile()), { recursive: true });
    fs.writeFileSync(runtimeFile(), JSON.stringify({mode:value.mode,distro:value.distro || null}));
    app.relaunch(); app.quit(); return true;
  });
  ipcMain.on('window:get-tone', event => {
    if (event.sender === window?.webContents) event.returnValue = themePreference;
  });
  ipcMain.on('window:get-appearance', event => {
    if (event.sender === window?.webContents) {
      event.returnValue = { supported: process.platform === 'win32', material: backgroundMaterial, opacity: backgroundOpacity };
    }
  });
  ipcMain.on('window:set-appearance', (event, value) => {
    if (event.sender !== window?.webContents || process.platform !== 'win32') return;
    const nextMaterial = themePolicy.material(value?.material);
    const nextOpacity = themePolicy.opacity(value?.opacity);
    if (backgroundMaterial !== nextMaterial || backgroundOpacity !== nextOpacity) {
      backgroundMaterial = nextMaterial;
      backgroundOpacity = nextOpacity;
      saveThemeState();
    }
    applyWindowAppearance();
  });
  ipcMain.on('window:set-tone', (event, tone, preference) => {
    if (event.sender !== window?.webContents || !['light', 'dark'].includes(tone)) return;
    preference = themePolicy.preference(preference);
    if (themePreference !== preference) {
      themePreference = preference;
      saveThemeState();
    }
    // Keep the opaque window surface in sync without reapplying the Windows backdrop.
    nativeTheme.themeSource = themePreference || 'system';
    if (process.platform !== 'win32' || backgroundMaterial === 'none') {
      window.setBackgroundColor(themePolicy.background(tone));
    }
  });
  ipcMain.handle('directory:choose', async event => {
    if (event.sender !== window?.webContents) throw new Error('无效请求');
    const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  });
  app.whenReady().then(async () => {
    if (await desktopUpdates.applyOnStartup()) { app.quit(); return; }
    await startBackend();
    desktopUpdates.start();
  }).catch(error => {
    logStartup(`failed ${error.stack || error.message}`);
    // Closing the app during startup stops the backend; that is not a startup failure.
    if (quitting) return;
    dialog.showErrorBox('无法启动 Fox CLI', error.message); app.quit();
  });
  app.on('before-quit', event => {
    if (quitting) return;
    if (!backend || backend.exitCode !== null) { quitting = true; destroyTray(); return; }
    event.preventDefault(); quitting = true;
    backend.stdin.end();
    const timer = setTimeout(() => { backend.kill(); destroyTray(); app.exit(); }, 6000);
    backend.once('exit', () => { clearTimeout(timer); destroyTray(); app.exit(); });
  });
  app.on('will-quit', destroyTray);
}
