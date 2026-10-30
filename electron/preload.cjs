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
    .app-shell { min-height: 0; }
    .workspace { padding-top: 40px !important; }
    .app-shell > .sidebar { min-height: 0; }
    .topbar { display: block !important; height: 0 !important; min-height: 0 !important; margin: 0 !important; padding: 0 !important; border: 0 !important; overflow: visible !important; }
    .topbar .breadcrumb { display: none !important; }
    .topbar .top-actions { position: fixed; top: 0; right: 148px; height: var(--desktop-title-height); align-items: center; gap: 8px; z-index: 1001; -webkit-app-region: no-drag; }
    .topbar .top-actions button, .topbar .top-actions .icon-button { border: 0 !important; background: transparent !important; box-shadow: none !important; outline: 0; }

    /* Tonal blocks instead of lines. Steps are mixed in OKLCH from the active theme, so they follow light/dark. */
    :root {
      --tier-card: color-mix(in oklch, var(--bg) 97.5%, var(--text) 2.5%);
      --tier-list: color-mix(in oklch, var(--bg) 95%, var(--text) 5%);
      --tier-input: color-mix(in oklch, var(--bg) 93%, var(--text) 7%);
    }
    .app-shell > .sidebar, .profiles-collapsed > .sidebar { border: 0 !important; }
    .session-layout { border: 0 !important; background: var(--tier-card) !important; }
    .session-sidebar { border: 0 !important; background: var(--tier-list) !important; }
    .chat-panel { background: transparent !important; }
    .chat-toolbar { border: 0 !important; }
    /* An unlayered .chat-panel{position:relative} in composer.css beats the layered fullscreen rule; restore it. */
    .directory-menu { display: none !important; }

    /* Dialogs: title bar icons must not float over an open modal. */
    body:has(.modal:not(.hidden)) .topbar .top-actions { visibility: hidden; }

    /* Model dialog: lighter title, sans rows, tonal header instead of rules. */
    #model-modal .modal-card { border: 0 !important; }
    #model-modal .modal-head { border-bottom: 0 !important; padding: 18px 24px 6px !important; }
    #model-modal .modal-head h2 { font: 500 15px/1.4 var(--sans) !important; letter-spacing: .02em !important; color: var(--text); }
    #model-modal #model-close { border: 0 !important; background: transparent !important; opacity: .6; }
    #model-modal #model-close:hover { opacity: 1; background: var(--btn-fill) !important; }
    #model-modal .modal-content { padding-top: 0 !important; }
    #model-options.model-grid { gap: 1px; padding-block: 4px 12px; }
    #model-options .command-option { font: 400 13px/1.4 var(--sans) !important; border-radius: 6px; }
    #model-options .model-grid-row { padding: 9px 12px !important; }
    #model-options .model-grid-row > span:not(:first-child) { font-family: var(--mono); font-size: 12px; color: var(--muted); }
    #model-options .model-grid-head { border-bottom: 0 !important; background: none !important; font: 400 11px/1.4 var(--sans) !important; letter-spacing: .06em; color: var(--muted); padding-block: 6px !important; }
    #model-options .model-grid-head > span { font-family: var(--sans) !important; font-size: 11px !important; }
    #model-options .command-option:hover { background: var(--btn-fill) !important; }
    #model-options .command-option[aria-pressed="true"] { background: color-mix(in oklch, var(--panel) 88%, var(--green) 12%) !important; }
    #model-options .command-option[aria-pressed="true"] .model-name { font-weight: 500; }
    #model-options .model-current-dot { width: 6px; height: 6px; }
    .chat-panel.chat-fullscreen { position: fixed !important; inset: 0 !important; width: 100% !important; height: 100dvh !important; padding-top: var(--desktop-title-height); box-sizing: border-box; background: var(--bg) !important; }
    #chat-align::after { opacity: 0 !important; transition: opacity .15s; }
    #chat-align:hover::after, #chat-align:focus-visible::after { opacity: 1 !important; }
    .composer { border-color: transparent !important; box-shadow: none !important; background: var(--tier-input) !important; }
    .composer, .composer:focus-within, .composer-input, .composer-input:focus-within, .composer textarea:focus { border-color: transparent !important; outline: 0 !important; transition: background .15s; }
    .composer:focus-within { box-shadow: none !important; background: color-mix(in oklch, var(--bg) 90%, var(--text) 10%) !important; }

    /* Buttons: no outline, a faint fill from the theme text color instead. */
    :root {
      --btn-fill: color-mix(in oklch, transparent, var(--text) 6%);
      --btn-fill-hover: color-mix(in oklch, transparent, var(--text) 11%);
      --btn-fill-active: color-mix(in oklch, transparent, var(--text) 15%);
      --btn-danger-fill: color-mix(in oklch, transparent, var(--danger-text, #c0584c) 10%);
      --btn-danger-fill-hover: color-mix(in oklch, transparent, var(--danger-text, #c0584c) 18%);
    }
    .tool-button, .head-actions .secondary-button, .composer-hint kbd {
      border: 0 !important; box-shadow: none !important; background: var(--btn-fill) !important;
      transition: background .15s, color .15s;
    }
    .tool-button:hover:not(:disabled), .head-actions .secondary-button:hover:not(:disabled) { background: var(--btn-fill-hover) !important; border: 0 !important; }
    .tool-button:active:not(:disabled), .head-actions .secondary-button:active:not(:disabled) { background: var(--btn-fill-active) !important; }
    .tool-button:disabled { background: var(--btn-fill) !important; opacity: .45; }
    :root .tool-button.danger { background: var(--btn-danger-fill) !important; border: 0 !important; }
    :root .tool-button.danger:hover:not(:disabled) { background: var(--btn-danger-fill-hover) !important; border: 0 !important; }
    .composer-hint kbd { background: color-mix(in oklch, transparent, var(--text) 9%) !important; }
    .tool-button:not(.danger), .head-actions .secondary-button { color: color-mix(in oklch, var(--text) 72%, var(--bg)) !important; }
    .tool-button:not(.danger):hover:not(:disabled), .head-actions .secondary-button:hover:not(:disabled) { color: var(--text) !important; }
    .tool-button:focus-visible, .head-actions .secondary-button:focus-visible { outline: 0 !important; box-shadow: 0 0 0 1px color-mix(in oklch, var(--green) 55%, transparent) !important; }
  `;
  document.head.append(style);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0 0 auto;height:36px;z-index:1000;pointer-events:none;';
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `
    <style>
      :host { color:var(--muted,#716d5c); font:12px system-ui,sans-serif; }
      header { height:36px; display:flex; align-items:center; background:transparent; user-select:none; }
      .label { flex:1; height:100%; min-width:0; margin-right:148px; padding-left:14px; pointer-events:auto; -webkit-app-region:drag; letter-spacing:.3px; }
      nav { display:flex; height:100%; pointer-events:auto; -webkit-app-region:no-drag; }
      button { display:grid; place-items:center; width:46px; height:100%; padding:0; border:0; border-radius:0; color:inherit; background:transparent; cursor:default; }
      button:hover { background:var(--panel2,#e8e1d2); color:var(--text,#292b23); }
      button:active { background:var(--line,#d3cbb9); }
      button:focus-visible { outline:2px solid var(--green,#62684a); outline-offset:-3px; }
      button[data-action=close]:hover { background:#bd4339; color:#fff; }
      button[data-action=close]:active { background:#a8362e; }
      svg { width:12px; height:12px; fill:none; stroke:currentColor; stroke-width:1.2; }
    </style>
    <header><span class="label"></span><nav aria-label="窗口控制">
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
