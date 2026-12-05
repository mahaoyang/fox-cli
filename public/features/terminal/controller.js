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
  let source = null;
  let term = null;
  let fitAddon = null;
  let resizeObserver = null;
  let resizeTimer = null;
  let alive = false;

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
      cursorBlink: true,
      fontSize: 13,
      lineHeight: 1.25,
      fontFamily: '"JetBrains Mono", "Cascadia Code", "Fira Code", Menlo, Consolas, monospace',
      theme: {
        background: '#0c0d10',
        foreground: '#e6edf3',
        cursor: '#7ee787',
        selectionBackground: 'rgba(126, 231, 135, 0.25)',
        black: '#0c0d10',
        red: '#ff7b72',
        green: '#3fb950',
        yellow: '#d29922',
        blue: '#58a6ff',
        magenta: '#bc8cff',
        cyan: '#39c5cf',
        white: '#b1bac4',
        brightBlack: '#6e7681',
        brightRed: '#ffa198',
        brightGreen: '#56d364',
        brightYellow: '#e3b341',
        brightBlue: '#79c0ff',
        brightMagenta: '#d2a8ff',
        brightCyan: '#56d4dd',
        brightWhite: '#f0f6fc',
      },
      scrollback: 5000,
    });
    if (FitCtor) {
      fitAddon = new FitCtor();
      term.loadAddon(fitAddon);
    }
    term.open(stage);
    term.onData(data => {
      if (!currentId || !open) return;
      api(`/api/instances/${currentId}/terminal/input`, {
        method: 'POST',
        body: JSON.stringify({ data }),
      }).catch(() => {});
    });
    resizeObserver = new ResizeObserver(() => {
      if (!open || !term || !fitAddon) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        try {
          fitAddon.fit();
          if (currentId && alive) {
            api(`/api/instances/${currentId}/terminal/resize`, {
              method: 'POST',
              body: JSON.stringify({ cols: term.cols, rows: term.rows }),
            }).catch(() => {});
          }
        } catch {}
      }, 60);
    });
    resizeObserver.observe(stage);
    return term;
  }

  function closeStream() {
    source?.close();
    source = null;
  }

  async function startProcess(id) {
    const t = ensureTerminal();
    try { fitAddon?.fit(); } catch {}
    const cwd = activeCwd?.() || '';
    const meta = await api(`/api/instances/${id}/terminal/start`, {
      method: 'POST',
      body: JSON.stringify({ cwd, cols: t.cols || 120, rows: t.rows || 30 }),
    });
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
          api(`/api/instances/${id}/terminal/resize`, {
            method: 'POST',
            body: JSON.stringify({ cols: t.cols, rows: t.rows }),
          }).catch(() => {});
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
      attach(item.id, { autoStart: true });
      requestAnimationFrame(() => { try { fitAddon?.fit(); } catch {} });
    } else {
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
    await api(`/api/instances/${currentId}/terminal/input`, {
      method: 'POST',
      body: JSON.stringify({ data: payload }),
    });
    setTimeout(() => {
      if (!currentId) return;
      api(`/api/instances/${currentId}/terminal/input`, {
        method: 'POST',
        body: JSON.stringify({ data: '\r' }),
      }).catch(() => {});
    }, 25);
    return true;
  }

  function syncInstance() {
    if (!open) return;
    const item = selected();
    if (!item) { setOpen(false); return; }
    if (item.id !== currentId) attach(item.id, { autoStart: true });
  }

  if (toggleBtn) toggleBtn.onclick = () => setOpen(!open);
  const btnCtrlC = $('#native-terminal-ctrlc');
  const btnEsc = $('#native-terminal-esc');
  const btnClear = $('#native-terminal-clear');
  const btnStop = $('#native-terminal-stop');
  const btnRestart = $('#native-terminal-restart');
  const btnExit = $('#native-terminal-exit');
  if (btnCtrlC) btnCtrlC.onclick = () => currentId && api(`/api/instances/${currentId}/terminal/input`, { method: 'POST', body: JSON.stringify({ data: '\x03' }) }).catch(() => {});
  if (btnEsc) btnEsc.onclick = () => currentId && api(`/api/instances/${currentId}/terminal/input`, { method: 'POST', body: JSON.stringify({ data: '\x1b' }) }).catch(() => {});
  if (btnClear) btnClear.onclick = () => term?.clear();
  if (btnStop) btnStop.onclick = () => currentId && api(`/api/instances/${currentId}/terminal/stop`, { method: 'POST' }).then(() => setAlive(false)).catch(err => toast(err, { prefix: '停止失败：', suffix: '' }));
  if (btnRestart) btnRestart.onclick = () => currentId && startProcess(currentId).catch(err => toast(err, { prefix: '重启失败：', suffix: '' }));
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
