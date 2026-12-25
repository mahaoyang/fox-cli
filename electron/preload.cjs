const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('foxDesktop', {
  platform: process.platform,
  channelDownloads: {
    onProgress: callback => {
      const listener = (_event, progress) => callback(progress);
      ipcRenderer.on('channels:download-progress', listener);
      return () => ipcRenderer.removeListener('channels:download-progress', listener);
    },
    cancel: id => ipcRenderer.send('channels:cancel-download', id),
  },
  themePreference: ipcRenderer.sendSync('window:get-tone'),
  appearance: ipcRenderer.sendSync('window:get-appearance'),
  setAppearance: value => ipcRenderer.send('window:set-appearance', value),
  update: { info: () => ipcRenderer.invoke('update:info'), check: () => ipcRenderer.invoke('update:check'), setAuto: value => ipcRenderer.invoke('update:auto', value),
    syncTime: () => ipcRenderer.invoke('update:syncTime'),
    onStatus: callback => { ipcRenderer.on('update:status', (_event, status) => callback(status)); }, install: () => ipcRenderer.invoke('update:install') },
  runtime: () => ipcRenderer.invoke('runtime:get'),
  setRuntime: value => ipcRenderer.invoke('runtime:set', value),
  setWindowTone: (tone, preference) => {
    if (tone === 'light' || tone === 'dark') ipcRenderer.send('window:set-tone', tone, preference);
  },
  pathForFile: file => webUtils.getPathForFile(file),
  chooseDirectory: () => ipcRenderer.invoke('directory:choose'),
});

// Desktop override CSS. index.html injects it synchronously after index.css (see foxDesktopStartup),
// so the first painted frame already has these rules. Injecting on DOMContentLoaded let the unstyled
// frame (index.css borders and lines) paint first.
const TITLE_HEIGHT = 44;
const desktopChromeCss = `
    html { --desktop-title-height: ${TITLE_HEIGHT}px; }
    .app-shell { min-height: 0; }
    .workspace { padding-top: calc(var(--desktop-title-height) + 4px) !important; }
    .topbar { display: block !important; height: 0 !important; min-height: 0 !important; margin: 0 !important; padding: 0 !important; border: 0 !important; overflow: visible !important; }
    .topbar .breadcrumb { display: none !important; }
    .topbar .top-actions { position: fixed; top: 0; right: 146px; height: var(--desktop-title-height); align-items: center; gap: 2px; padding-right: 10px; z-index: 1001; }
    /* Only the buttons take clicks; the space around them drags the window. */
    .topbar .top-actions > * { -webkit-app-region: no-drag; }
    .topbar .top-actions::after { content: ""; position: absolute; right: 0; top: 50%; width: 1px; height: 14px; transform: translateY(-50%); background: color-mix(in oklch, var(--text) 14%, transparent); pointer-events: none; }
    .topbar .top-actions button, .topbar .top-actions .icon-button { border: 0 !important; box-shadow: none !important; outline: 0; }

    /* Tonal blocks instead of lines. Steps are mixed in OKLCH from the active theme, so they follow light/dark. */
    :root {
      --tier-card: color-mix(in oklch, var(--bg) 97.5%, var(--text) 2.5%);
      --tier-input: color-mix(in oklch, var(--bg) 93%, var(--text) 7%);
      --desktop-bg-opacity: 100%;
    }
    /* One flat surface to the window edges: no differently tinted margin around the chat block. */
    html, body, .app-shell, .workspace { background: var(--tier-card) !important; }
    html[data-glass="on"], html[data-glass="on"] body, html[data-glass="on"] .workspace { background: transparent !important; }
    html[data-glass="on"] .app-shell { background: color-mix(in srgb, var(--tier-card) var(--desktop-bg-opacity), transparent) !important; }
    /* A separate layer, so ui/glass.js can cut the menus that open over it out of the fill alone. */
    html[data-glass="on"] .composer { isolation: isolate; background: transparent !important; }
    html[data-glass="on"] .composer:has(:is(.effort-menu, .slash-search, .file-search):is(:not(.hidden), [data-glass-sheet])) { z-index: var(--layer-composer-menu); }
    html[data-glass="on"] .composer::before { content: ""; position: absolute; inset: 0; z-index: -1; border-radius: inherit; background: color-mix(in srgb, var(--tier-input) var(--desktop-bg-opacity), transparent); clip-path: var(--glass-cut, none); transition: background .15s; pointer-events: none; }
    html[data-glass="on"] .composer:focus-within::before { background: color-mix(in srgb, color-mix(in oklch, var(--bg) 90%, var(--text) 10%) var(--desktop-bg-opacity), transparent); }
    html[data-glass="on"] #model-modal .modal-card[data-glass-sheet],
    html[data-glass="on"] #effort-menu[data-glass-sheet] { background: var(--glass-sheet) !important; }
    .session-layout { border: 0 !important; background: transparent !important; }
    .chat-panel { background: transparent !important; }
    /* Only the full screen button lives there, and the window has its own. */
    .chat-toolbar { height: 0 !important; min-height: 0 !important; padding: 0 !important; border: 0 !important; }
    .directory-menu { display: none !important; }

    /* The window itself is full screen already. */
    #chat-fullscreen { display: none !important; }

    /* Dialogs: title bar icons must not float over an open modal. */
    .topbar .top-actions { transition: opacity var(--motion-normal) linear var(--motion-card-out), visibility var(--motion-normal) linear var(--motion-card-out); }
    body:has(.modal:not(.hidden)) .topbar .top-actions { visibility: hidden; opacity: 0; transition-duration: var(--motion-card-out); transition-delay: 0s; }
    @media (prefers-reduced-motion: reduce) { .topbar .top-actions { transition: none !important; } }

    /* Model dialog: one quiet scale (title 15, body 13, meta 12), text > muted hierarchy, green only for selection. */
    #model-modal .modal-card { display: flex !important; flex-direction: column; width: min(620px, calc(100vw - 48px)) !important; max-height: calc(100dvh - 40px) !important; overflow: hidden !important; border: 0 !important; border-radius: 14px !important; background: var(--bg) !important; box-shadow: 0 12px 40px color-mix(in oklch, var(--text) 16%, transparent) !important; }
    #model-modal .modal-head { flex: 0 0 auto; border: 0 !important; padding: 16px 20px 8px !important; }
    #model-modal .modal-head h2 { margin: 0 !important; font: 600 15px/1.4 var(--sans) !important; letter-spacing: 0 !important; color: var(--text); }
    #model-price-note { font-size: 12px !important; color: color-mix(in oklch, var(--text) 45%, var(--bg)) !important; }
    #model-modal #model-close { border: 0 !important; background: transparent !important; opacity: .5; }
    #model-modal #model-close:hover { opacity: 1; background: var(--btn-fill) !important; }
    #model-modal .modal-content { flex: 1 1 auto; min-height: 0; overflow-y: auto; scrollbar-gutter: stable; padding: 0 12px 16px 20px !important; }
    #model-modal .modal-content::-webkit-scrollbar { width: 10px; }
    #model-modal .modal-content::-webkit-scrollbar-track { background: transparent; margin-block: 8px; }
    #model-modal .modal-content::-webkit-scrollbar-thumb { background: color-mix(in oklch, var(--text) 18%, transparent); border: 3px solid transparent; background-clip: padding-box; border-radius: 6px; }
    #model-modal .modal-content::-webkit-scrollbar-thumb:hover { background: color-mix(in oklch, var(--text) 32%, transparent); background-clip: padding-box; }
    #model-options.model-grid { gap: 1px; padding: 6px !important; overflow: visible !important; border-radius: 10px; background: color-mix(in oklch, var(--text) 3.5%, transparent); }
    #model-options .model-price-unit { padding: 2px 10px 4px; margin: 0; font-size: 11px; color: color-mix(in oklch, var(--text) 42%, var(--bg)); }
    #model-options .command-option { border-radius: 8px; font: 400 13px/1.4 var(--sans) !important; color: var(--text) !important; }
    #model-options .model-grid-row { position: relative; padding: 8px 10px 8px 24px !important; gap: 8px; }
    #model-options.model-price-grid .model-grid-row { min-width: 0 !important; grid-template-columns: minmax(120px, 1fr) 52px 52px 52px 68px; }
    #model-options .model-grid-row > span:not(:first-child) { font: 400 12px/1.4 var(--mono) !important; color: color-mix(in oklch, var(--text) 55%, var(--bg)) !important; }
    #model-options .model-grid-head { padding: 2px 10px 2px 24px !important; border: 0 !important; background: none !important; }
    #model-options .model-grid-head > span { font: 400 11px/1.4 var(--sans) !important; color: color-mix(in oklch, var(--text) 42%, var(--bg)) !important; }
    #model-options .model-name { display: inline-flex; align-items: center; gap: 6px; font-size: 13px !important; color: var(--text); }
    #model-options .model-default-badge { font-size: 11px; color: color-mix(in oklch, var(--text) 42%, var(--bg)); margin: 0; }
    #model-options .model-current-dot { position: absolute; left: 10px; top: 50%; transform: translateY(-50%); width: 6px; height: 6px; margin: 0; fill: var(--green); }
    #model-options .command-option:not([aria-pressed="true"]):hover { background: color-mix(in oklch, var(--bg) 94%, var(--text) 6%) !important; }
    #model-options .command-option[aria-pressed="true"] { background: color-mix(in oklch, var(--bg) 91%, var(--green) 9%) !important; }
    #model-options .command-option[aria-pressed="true"] .model-name { font-weight: 500; }
    #model-options .command-option[aria-pressed="true"] .model-grid-row > span:not(:first-child), #model-options .model-grid-row[aria-pressed="true"] > span:not(:first-child) { color: color-mix(in oklch, var(--text) 75%, var(--bg)) !important; }
    /* CLI default marker: the text glyph varies by font, so draw a small outlined diamond instead. */
    .model-default-badge { position: relative; display: inline-block; width: 6px; height: 6px; margin: 0 !important; font-size: 0 !important; line-height: 0; flex: 0 0 auto; vertical-align: middle; }
    .model-default-badge::before { content: ''; position: absolute; inset: 0; box-sizing: border-box; border: 1px solid color-mix(in oklch, var(--text) 45%, var(--bg)); transform: rotate(45deg) scale(.9); border-radius: 1px; }
    /* Effort chips (.command-option span forces 9px, so reset inner spans). */
    .effort-option > span:first-child { font: inherit !important; color: inherit !important; margin: 0 !important; }
    .effort-option .effort-selected-badge { margin: 0 !important; font: 600 12px/1 var(--sans) !important; color: var(--green) !important; }
        #model-options .effort-options { border: 0 !important; margin-top: 8px !important; padding: 10px 12px 12px !important; border-radius: 10px; background: color-mix(in oklch, var(--text) 3.5%, transparent); }
    #model-options .effort-options > span { display: block; margin: 0 !important; font: 400 12px/1.4 var(--sans) !important; color: color-mix(in oklch, var(--text) 55%, var(--bg)) !important; }
    #model-options .effort-options > div { flex-direction: row !important; flex-wrap: wrap; gap: 6px !important; margin-top: 8px !important; }
    #model-options .effort-options .effort-option { position: relative; width: auto !important; flex: 1 1 80px; justify-content: center; min-height: 32px; padding: 5px 22px !important; border-radius: 8px !important; font: 400 13px/1.4 var(--sans) !important; color: color-mix(in oklch, var(--text) 78%, var(--bg)) !important; background: color-mix(in oklch, var(--bg) 92%, var(--text) 8%) !important; }
    #model-options .effort-options .effort-option:hover { background: color-mix(in oklch, var(--bg) 87%, var(--text) 13%) !important; color: var(--text) !important; }
    #model-options .effort-options .effort-option[aria-pressed="true"] { background: color-mix(in oklch, var(--bg) 85%, var(--green) 15%) !important; color: var(--text) !important; font-weight: 500; }
    #model-options .effort-options .effort-selected-badge { position: absolute; right: 8px; top: 50%; transform: translateY(-50%); }
    /* Composer effort menu. */
    #effort-menu { min-width: 120px !important; padding: 4px !important; border: 0 !important; border-radius: 10px !important; background: color-mix(in oklch, var(--bg) 96%, var(--text) 4%) !important; box-shadow: 0 6px 22px color-mix(in oklch, var(--text) 16%, transparent), 0 0 0 1px color-mix(in oklch, var(--text) 6%, transparent) !important; }
    #effort-menu .effort-option { display: flex !important; align-items: center; justify-content: space-between; gap: 12px; min-height: 30px; padding: 5px 10px !important; border-radius: 7px !important; font: 400 13px/1.4 var(--sans) !important; color: var(--text) !important; background: transparent !important; }
    #effort-menu .effort-option:hover { background: color-mix(in oklch, var(--bg) 90%, var(--text) 10%) !important; }
    #effort-menu .effort-option[aria-pressed="true"] { background: color-mix(in oklch, var(--bg) 88%, var(--green) 12%) !important; font-weight: 500; }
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
    .tool-button, .head-actions .secondary-button {
      border: 0 !important; box-shadow: none !important; background: var(--btn-fill) !important;
      transition: background .15s, color .15s;
    }
    .tool-button:hover:not(:disabled), .head-actions .secondary-button:hover:not(:disabled) { background: var(--btn-fill-hover) !important; border: 0 !important; }
    .tool-button:active:not(:disabled), .head-actions .secondary-button:active:not(:disabled) { background: var(--btn-fill-active) !important; }
    .tool-button:disabled { background: var(--btn-fill) !important; opacity: .45; }
    :root .tool-button.danger { background: var(--btn-danger-fill) !important; border: 0 !important; }
    :root .tool-button.danger:hover:not(:disabled) { background: var(--btn-danger-fill-hover) !important; border: 0 !important; }
    .tool-button:not(.danger), .head-actions .secondary-button { color: color-mix(in oklch, var(--text) 72%, var(--bg)) !important; }
    .tool-button:not(.danger):hover:not(:disabled), .head-actions .secondary-button:hover:not(:disabled) { color: var(--text) !important; }
    .tool-button:focus-visible, .head-actions .secondary-button:focus-visible { outline: 0 !important; box-shadow: 0 0 0 1px color-mix(in oklch, var(--green) 55%, transparent) !important; }
`;

// Keep the window chrome available during startup as well as in the workspace.
window.addEventListener('DOMContentLoaded', () => {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0 0 auto;height:' + TITLE_HEIGHT + 'px;z-index:1000;pointer-events:auto;-webkit-app-region:drag;';
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `
    <style>
      :host { color:var(--muted,#716d5c); font:12px system-ui,sans-serif; }
      header { height:${TITLE_HEIGHT}px; display:flex; align-items:center; background:transparent; user-select:none; }
      .label { flex:1; display:flex; align-items:center; gap:6px; height:100%; min-width:0; padding-left:14px; pointer-events:auto; -webkit-app-region:drag; }
      .label img { width:16px; height:16px; flex:none; display:block; margin-top:-1px; border-radius:22%; }
      .label b { font:600 13px/1 system-ui,sans-serif; letter-spacing:.2px; color:var(--text,#292b23); white-space:nowrap; }
      nav { display:flex; height:100%; pointer-events:auto; -webkit-app-region:no-drag; }
      button { display:grid; place-items:center; width:46px; height:100%; padding:0; border:0; border-radius:0; color:inherit; background:transparent; cursor:default; }
      button:hover { background:var(--panel2,#e8e1d2); color:var(--text,#292b23); }
      button:active { background:var(--line,#d3cbb9); }
      button:focus-visible { outline:2px solid var(--green,#62684a); outline-offset:-3px; }
      button[data-action=close]:hover { background:#bd4339; color:#fff; }
      button[data-action=close]:active { background:#a8362e; }
      svg { width:12px; height:12px; fill:none; stroke:currentColor; stroke-width:1.2; }
    </style>
    <header><span class="label"><img alt="" draggable="false" src="/fox.svg"><b>fox cli</b></span><nav aria-label="窗口控制">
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
  // The host provides a continuous native drag region, including the empty space before controls.
  // Chromium applies drag/no-drag regions in DOM order and later ones win,
  // so the host goes first and the page's no-drag .top-actions (later in the DOM) cuts out the buttons.
  document.body.prepend(host);
  // First paint can precede DOMContentLoaded. Reveal the window only once its
  // draggable title bar and controls have actually been mounted.
  ipcRenderer.send('window:chrome-ready');
});

contextBridge.exposeInMainWorld('foxDesktopStartup', {
  chromeCss: desktopChromeCss,
  workspaceReady: () => ipcRenderer.send('update:startup-ready'),
});
