const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const { discoverWsl, chooseRuntime, wslLaunch } = require('./runtime.cjs');
let backend, window, origin, quitting = false, runtimeInfo;
const startedAt = performance.now();
const logStartup = message => {
  const file = path.join(app.getPath('userData'), 'startup.log');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${new Date().toISOString()} +${Math.round(performance.now() - startedAt)}ms ${message}\n`);
};
const runtimeFile = () => path.join(app.getPath('userData'), 'runtime.json');
async function startBackend() {
  Menu.setApplicationMenu(null);
  const root = app.isPackaged ? path.join(process.resourcesPath, 'backend') : path.resolve(__dirname, '..');
  // Show a local startup surface while the backend and WSL initialize.
  window = new BrowserWindow({ frame: true, autoHideMenuBar: true, width: 1280, height: 850, minWidth: 620, minHeight: 480, backgroundColor: '#eee7d9', icon: path.join(root, 'public', 'fox.png'), webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, partition: 'persist:fox-cli' } });
  window.removeMenu();
  window.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//i.test(url)) void shell.openExternal(url); return { action: 'deny' }; });
  window.webContents.on('will-navigate', (event, url) => { if (origin && new URL(url).origin !== origin) event.preventDefault(); });
  const startupSurface = window.loadFile(path.join(__dirname, 'startup.html'));
  startupSurface.then(() => logStartup('window shown'), () => {});
  logStartup('runtime detection started');
  let launch = { command: process.execPath, args: [path.join(root, 'server.mjs')] };
  if (process.platform === 'win32') {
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
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', HOST: '127.0.0.1', PORT: '41877', FOX_DESKTOP: '1' }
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
    backend.stdout.on('data', data => { output += data; const match = output.match(/FOX_READY:(\d+)/); if (match) { clearTimeout(timer); resolve(Number(match[1])); } });
  });
  ready = true;
  logStartup(`ready port=${port}`);
  origin = `http://127.0.0.1:${port}`;
  if (quitting || window.isDestroyed()) return;
  // Complete the local navigation before replacing it with the application.
  await startupSurface;
  await window.loadURL(origin);
  logStartup('interface loaded');
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { window?.restore(); window?.focus(); });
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
  ipcMain.on('window:set-tone', (event, tone) => {
    if (event.sender !== window?.webContents || !['light', 'dark'].includes(tone)) return;
    // Windows can briefly expose the native BrowserWindow surface while restoring
    // from minimize. Keep that surface in sync with the renderer theme.
    window.setBackgroundColor(tone === 'dark' ? '#0d0e0a' : '#eee7d9');
  });
  ipcMain.handle('directory:choose', async event => {
    if (event.sender !== window?.webContents) throw new Error('无效请求');
    const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  });
  app.whenReady().then(startBackend).catch(error => { logStartup(`failed ${error.stack || error.message}`); dialog.showErrorBox('无法启动 Fox CLI', error.message); app.quit(); });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (quitting) return;
    if (!backend || backend.exitCode !== null) { quitting = true; return; }
    event.preventDefault(); quitting = true;
    backend.stdin.end();
    const timer = setTimeout(() => { backend.kill(); app.exit(); }, 6000);
    backend.once('exit', () => { clearTimeout(timer); app.exit(); });
  });
}
