const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('foxDesktop', {
  platform: process.platform,
  themePreference: ipcRenderer.sendSync('window:get-tone'),
  update: { info: () => ipcRenderer.invoke('update:info'), check: () => ipcRenderer.invoke('update:check'), install: () => ipcRenderer.invoke('update:install') },
  runtime: () => ipcRenderer.invoke('runtime:get'),
  setRuntime: value => ipcRenderer.invoke('runtime:set', value),
  setWindowTone: (tone, preference) => {
    if (tone === 'light' || tone === 'dark') ipcRenderer.send('window:set-tone', tone, preference);
  },
  pathForFile: file => webUtils.getPathForFile(file),
  chooseDirectory: () => ipcRenderer.invoke('directory:choose'),
});

// Keep the window chrome available during startup as well as in the workspace.
window.addEventListener('DOMContentLoaded', () => {
  const style = document.createElement('style');
  style.textContent = `
    html { --desktop-title-height: 36px; }
    body { padding-top: var(--desktop-title-height); box-sizing: border-box; }
    .app-shell { height: calc(100dvh - var(--desktop-title-height)); min-height: 0; }
    .app-shell > .sidebar { min-height: 0; }
    .modal { top: var(--desktop-title-height); }
    .chat-panel.chat-fullscreen { top: var(--desktop-title-height); height: calc(100dvh - var(--desktop-title-height)); }
  `;
  document.head.append(style);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0 0 auto;height:36px;z-index:1000;';
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `
    <style>
      :host { color:var(--muted,#716d5c); font:12px system-ui,sans-serif; }
      header { height:35px; display:flex; align-items:center; background:var(--bg,#eee7d9); border-bottom:1px solid var(--line,#d3cbb9); -webkit-app-region:drag; user-select:none; }
      .label { flex:1; min-width:0; padding-left:14px; letter-spacing:.3px; }
      nav { display:flex; height:100%; -webkit-app-region:no-drag; }
      button { display:grid; place-items:center; width:46px; height:100%; padding:0; border:0; border-radius:0; color:inherit; background:transparent; cursor:default; }
      button:hover { background:var(--panel2,#e8e1d2); color:var(--text,#292b23); }
      button:active { background:var(--line,#d3cbb9); }
      button:focus-visible { outline:2px solid var(--green,#62684a); outline-offset:-3px; }
      button[data-action=close]:hover { background:#bd4339; color:#fff; }
      button[data-action=close]:active { background:#a8362e; }
      svg { width:12px; height:12px; fill:none; stroke:currentColor; stroke-width:1.2; }
    </style>
    <header><span class="label">Fox CLI</span><nav aria-label="窗口控制">
      <button data-action="minimize" aria-label="最小化" title="最小化"><svg viewBox="0 0 12 12"><path d="M1 6.5h10"/></svg></button>
      <button data-action="maximize" aria-label="最大化" title="最大化"><svg viewBox="0 0 12 12"><path d="M1.5 1.5h9v9h-9z"/></svg></button>
      <button data-action="close" aria-label="关闭" title="关闭"><svg viewBox="0 0 12 12"><path d="m1.5 1.5 9 9m0-9-9 9"/></svg></button>
    </nav></header>`;
  shadow.querySelectorAll('button').forEach(button => {
    button.addEventListener('click', () => ipcRenderer.send('window:action', button.dataset.action));
  });
  const update = state => {
    const button = shadow.querySelector('[data-action=maximize]');
    button.title = state.maximized ? '向下还原' : '最大化';
    button.setAttribute('aria-label', button.title);
    button.querySelector('path').setAttribute('d', state.maximized ? 'M3.5 1.5h7v7m-9-5h7v7h-7z' : 'M1.5 1.5h9v9h-9z');
  };
  ipcRenderer.on('window:state', (_event, state) => update(state));
  ipcRenderer.invoke('window:state').then(update).catch(() => {});
  document.body.append(host);
  // First paint can precede DOMContentLoaded. Reveal the window only once its
  // draggable title bar and controls have actually been mounted.
  ipcRenderer.send('window:chrome-ready');
});
