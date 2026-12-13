const { syncWindowsTime } = require('./time-sync.cjs');
const path = require('node:path');
const { createDesktopUpdates } = require('./app-update.cjs');

function createUpdateIpc({ app, ipcMain, currentWindow, currentOrigin, spawn, log }) {
  const updates = createDesktopUpdates({
    current: app.getVersion(),
    installable: app.isPackaged && process.platform === 'win32' && process.arch === 'x64',
    userData: app.getPath('userData'),
    legacyDirectory: path.join(app.getPath('temp'), 'fox-cli-updates'),
    executable: process.execPath,
    spawn,
    quit: () => app.quit(),
    log,
    report(status) {
      const window = currentWindow();
      if (window && !window.isDestroyed()) window.webContents.send('update:status', status);
    },
  });
  const authorized = event => {
    const origin = currentOrigin();
    return Boolean(origin && event.sender === currentWindow()?.webContents && event.senderFrame?.url === origin + '/');
  };
  ipcMain.on('update:startup-ready', event => {
    if (authorized(event)) updates.startupReady();
  });
  for (const [name, operation] of Object.entries({
    info: updates.info,
    syncTime: syncWindowsTime,
    check: updates.check,
    auto: updates.setEnabled,
    install: updates.install,
  })) {
    ipcMain.handle(`update:${name}`, (event, ...args) => {
      if (!authorized(event)) throw new Error('无效请求');
      // Only the setting operation consumes renderer input.
      return name === 'auto' ? operation(args[0]) : operation();
    });
  }
  return updates;
}

module.exports = { createUpdateIpc };
