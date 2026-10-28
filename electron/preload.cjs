const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('foxDesktop', {
  platform: process.platform,
  runtime: () => ipcRenderer.invoke('runtime:get'),
  setRuntime: value => ipcRenderer.invoke('runtime:set', value),
  pathForFile: file => webUtils.getPathForFile(file),
  chooseDirectory: () => ipcRenderer.invoke('directory:choose'),
});
