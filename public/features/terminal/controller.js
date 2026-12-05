import { $, toast } from '../../modules/ui.js';
import { api } from '../../modules/api.js';

function decodeBase64Bytes(b64) {
  if (!b64) return new Uint8Array(0);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export function createNativeTerminal({ selected, activeCwd }) {
  const root = $('#native-terminal');
  const stage = $('#native-terminal-stage');
  const dot = $('#native-terminal-dot');
  const label = $('#native-terminal-label');
  const toggleBtn = $('#terminal-toggle');
  const chatBody = $('.chat-body');

  let open = false;
  let currentId = null;
  let openedTabKey = null;
  let source = null;
  let term = null;
  let fitAddon = null;
  let resizeObserver = null;
  let resizeTimer = null;
  let alive = false;
  let lastResumeStartAt = 0;
  let resumeFallbackDone = false;

  function buildTheme() {
    const isLight = document.documentElement.getAttribute('data-tone') === 'light';
    const styles = getComputedStyle(document.documentElement);
    const fg = styles.getPropertyValue('--ink').trim() || (isLight ? '#1f2328' : '#e6edf3');
    const cursor = styles.getPropertyValue('--green').trim() || (isLight ? '#1a7f37' : '#7ee787');
    return isLight
      ? {
          background: 'rgba(0, 0, 0, 0)',
          foreground: fg,
          cursor,
          selectionBackground: 'rgba(26, 127, 55, 0.18)',
          black: '#24292f',
          red: '#cf222e',
          green: '#116329',
          yellow: '#9a6700',
          blue: '#0969da',
          magenta: '#8250df',
          cyan: '#1b7c83',
          white: '#6e7781',
          brightBlack: '#57606a',
          brightRed: '#a40e26',
          brightGreen: '#1a7f37',
          brightYellow: '#bf8700',
          brightBlue: '#218bff',
          brightMagenta: '#a475f9',
          brightCyan: '#3192aa',
          brightWhite: '#8c959f',
        }
      : {
          background: 'rgba(0, 0, 0, 0)',
          foreground: '#edf1f7',
          cursor,
          selectionBackground: 'rgba(126, 231, 135, 0.24)',
          black: '#1c2128',
          red: '#ff6b6b',
          green: '#4ade80',
          yellow: '#facc15',
          blue: '#3b82f6',
          magenta: '#c084fc',
          cyan: '#22d3ee',
          white: '#d0d7de',
          brightBlack: '#7d8590',
          brightRed: '#ff8a8a',
          brightGreen: '#6ee7b7',
          brightYellow: '#fde047',
          brightBlue: '#60a5fa',
          brightMagenta: '#d8b4fe',
          brightCyan: '#67e8f9',
          brightWhite: '#ffffff',
        };
  }

  function resolveFontSize() {
    const scale = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--font-scale')) || 1;
    return Math.round(12 * scale * 2) / 2;
  }

  function fitAndSyncSize() {
    if (!open || !term || !fitAddon) return;
    try {
      fitAddon.fit();
      if (currentId && alive) {
        api(`/api/instances/${currentId}/terminal/resize`, 'POST', { cols: term.cols, rows: term.rows }).catch(() => {});
      }
    } catch {}
  }

  function currentTabKey(item = selected()) {
    return item ? `${item.id}:${item.sessionId || ''}` : '';
  }

  function setAlive(next, meta = null) {
    alive = !!next;
    dot?.classList.toggle('alive', alive);
    if (label) {
      const item = selected();
      const name = item?.name || item?.provider || 'CLI';
      const cwd = meta?.cwd || activeCwd?.() || '';
      label.textContent = `${name}${alive ? ' · 运行中' : ' · 已停止'}${cwd ? ` · ${cwd}` : ''}`;
    }
  }

  function ensureTerminal() {
    if (term) return term;
    const TerminalCtor = window.Terminal;
    const FitCtor = window.FitAddon?.FitAddon;
    if (!TerminalCtor) throw new Error('xterm.js 未加载');
    term = new TerminalCtor({
      allowTransparency: true,
      cursorBlink: true,
      cursorStyle: 'block',
      fontSize: resolveFontSize(),
      lineHeight: 1.18,
      letterSpacing: 0,
      fontWeight: '400',
      fontWeightBold: '600',
      fontFamily: '"Cascadia Mono", "Cascadia Code", "JetBrains Mono", "Fira Code", Menlo, Consolas, monospace',
      customGlyphs: true,
      rescaleOverlappingGlyphs: true,
      theme: buildTheme(),
      scrollback: 5000,
    });
    new MutationObserver(() => {
      if (!term) return;
      term.options.theme = buildTheme();
      const nextSize = resolveFontSize();
      if (term.options.fontSize !== nextSize) {
        term.options.fontSize = nextSize;
        fitAndSyncSize();
      }
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-tone', 'data-font-size'] });
    if (FitCtor) {
      fitAddon = new FitCtor();
      term.loadAddon(fitAddon);
    }
    term.open(stage);
    term.onData(data => {
      if (!currentId || !open) return;
      api(`/api/instances/${currentId}/terminal/input`, 'POST', { data }).catch(() => {});
    });
    resizeObserver = new ResizeObserver(() => {
      if (!open || !term || !fitAddon) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => fitAndSyncSize(), 60);
    });
    resizeObserver.observe(stage);
    return term;
  }

  function closeStream() {
    source?.close();
    source = null;
  }

  async function startProcess(id, { resumeMode = 'auto' } = {}) {
    const t = ensureTerminal();
    try { fitAddon?.fit(); } catch {}
    const cwd = activeCwd?.() || '';
    const sessionId = selected()?.sessionId || '';
    const meta = await api(`/api/instances/${id}/terminal/start`, 'POST', {
      cwd,
      sessionId,
      resumeMode,
      cols: t.cols || 120,
      rows: t.rows || 30,
    });
    lastResumeStartAt = meta?.resumed ? Date.now() : 0;
    resumeFallbackDone = false;
    if (meta?.resumeReason) toast(meta.resumeReason);
    setAlive(true, meta);
  }

  function attach(id, { autoStart = true } = {}) {
    closeStream();
    currentId = id;
    const t = ensureTerminal();
    t.reset();
    if (!id) { setAlive(false); return; }
    const src = new EventSource(`/api/instances/${id}/terminal/stream`);
    source = src;
    src.addEventListener('ready', async e => {
      if (source !== src) return;
      const payload = JSON.parse(e.data);
      if (payload.history) t.write(decodeBase64Bytes(payload.history));
      setAlive(payload.meta?.alive, payload.meta);
      if (!payload.meta?.alive && autoStart) {
        try { await startProcess(id); } catch (err) { toast(err, { prefix: '启动原生终端失败：', suffix: '' }); }
      } else if (payload.meta?.alive) {
        try {
          fitAddon?.fit();
          api(`/api/instances/${id}/terminal/resize`, 'POST', { cols: t.cols, rows: t.rows }).catch(() => {});
        } catch {}
      }
    });
    src.addEventListener('started', e => {
      if (source !== src) return;
      setAlive(true, JSON.parse(e.data));
    });
    src.addEventListener('data', e => {
      if (source !== src) return;
      const { data } = JSON.parse(e.data);
      if (data) t.write(decodeBase64Bytes(data));
    });
    src.addEventListener('exit', e => {
      if (source !== src) return;
      const { code } = JSON.parse(e.data);
      setAlive(false);
      if (code && code !== 0 && lastResumeStartAt && (Date.now() - lastResumeStartAt) < 2500 && !resumeFallbackDone && currentId) {
        resumeFallbackDone = true;
        lastResumeStartAt = 0;
        toast('恢复会话失败，已自动以新对话重启');
        startProcess(currentId, { resumeMode: 'new' }).catch(() => {});
        return;
      }
      lastResumeStartAt = 0;
      t.write(`\r\n\x1b[90m[进程已退出，exit=${code ?? 0}，点击「重启」重新打开]\x1b[0m\r\n`);
    });
  }

  function setOpen(next) {
    const item = selected();
    if (next && !item) { toast('请先选择一个账号配置'); return; }
    open = !!next;
    root?.classList.toggle('hidden', !open);
    chatBody?.classList.toggle('terminal-mode', open);
    toggleBtn?.setAttribute('aria-pressed', String(open));
    if (open) {
      openedTabKey = currentTabKey(item);
      attach(item.id, { autoStart: true });
      requestAnimationFrame(() => { try { fitAddon?.fit(); } catch {} });
    } else {
      openedTabKey = null;
      closeStream();
    }
  }

  async function sendFromComposer(text) {
    if (!open || !currentId) return false;
    const trimmed = String(text ?? '');
    if (!trimmed.trim()) return true;
    if (!alive) {
      try { await startProcess(currentId); } catch (err) { toast(err, { prefix: '启动原生终端失败：', suffix: '' }); return true; }
    }
    const payload = `\x1b[200~${trimmed}\x1b[201~`;
    await api(`/api/instances/${currentId}/terminal/input`, 'POST', { data: payload });
    setTimeout(() => {
      if (!currentId) return;
      api(`/api/instances/${currentId}/terminal/input`, 'POST', { data: '\r' }).catch(() => {});
    }, 25);
    return true;
  }

  function syncInstance() {
    if (!open) return;
    const item = selected();
    if (!item || currentTabKey(item) !== openedTabKey) {
      setOpen(false);
    }
  }

  if (toggleBtn) toggleBtn.onclick = () => setOpen(!open);
  const btnCtrlC = $('#native-terminal-ctrlc');
  const btnEsc = $('#native-terminal-esc');
  const btnClear = $('#native-terminal-clear');
  const btnStop = $('#native-terminal-stop');
  const btnResume = $('#native-terminal-resume');
  const btnNew = $('#native-terminal-new');
  const btnRestart = $('#native-terminal-restart');
  const btnExit = $('#native-terminal-exit');
  if (btnCtrlC) btnCtrlC.onclick = () => currentId && api(`/api/instances/${currentId}/terminal/input`, 'POST', { data: '\x03' }).catch(() => {});
  if (btnEsc) btnEsc.onclick = () => currentId && api(`/api/instances/${currentId}/terminal/input`, 'POST', { data: '\x1b' }).catch(() => {});
  if (btnClear) btnClear.onclick = () => term?.clear();
  if (btnStop) btnStop.onclick = () => currentId && api(`/api/instances/${currentId}/terminal/stop`, 'POST').then(() => setAlive(false)).catch(err => toast(err, { prefix: '停止失败：', suffix: '' }));
  if (btnResume) btnResume.onclick = () => currentId && startProcess(currentId, { resumeMode: 'resume' }).catch(err => toast(err, { prefix: '恢复会话失败：', suffix: '' }));
  if (btnNew) btnNew.onclick = () => currentId && startProcess(currentId, { resumeMode: 'new' }).catch(err => toast(err, { prefix: '启动新对话失败：', suffix: '' }));
  if (btnRestart) btnRestart.onclick = () => currentId && startProcess(currentId, { resumeMode: 'auto' }).catch(err => toast(err, { prefix: '重启失败：', suffix: '' }));
  if (btnExit) btnExit.onclick = () => setOpen(false);
  window.addEventListener('keydown', e => {
    if (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.code === 'Backquote') {
      e.preventDefault();
      setOpen(!open);
    }
  });

  return {
    isOpen: () => open,
    setOpen,
    sendFromComposer,
    syncInstance,
  };
}
