import { body, sendJson } from './http.mjs';

export function createTerminalRoutes({ terminal, resolveCommand }) {
  return async ({ req, res, id, action, item }) => {
    if (!terminal || !action || !action.startsWith('terminal')) return;
    if (req.method === 'GET' && action === 'terminal/stream') {
      terminal.attach(req, res, id);
      return;
    }
    if (req.method === 'GET' && action === 'terminal/status') {
      return sendJson(res, 200, terminal.status(id));
    }
    if (req.method === 'POST' && action === 'terminal/start') {
      const data = await body(req);
      const resolved = await resolveCommand({ id, item, data });
      if (resolved.status !== 200) return sendJson(res, resolved.status, resolved.value);
      const { binary, env = {}, unsetEnv = [], args = [], resumed = false, canResume = false, resumeReason = '' } = resolved.value;
      const cwd = data.cwd || item?.cwd || undefined;
      const meta = terminal.start(id, {
        binary,
        args,
        env,
        unsetEnv,
        cwd,
        cols: data.cols,
        rows: data.rows,
      });
      return sendJson(res, 200, { ...meta, resumed, canResume, resumeReason });
    }
    if (req.method === 'POST' && action === 'terminal/input') {
      const data = await body(req);
      const ok = terminal.write(id, data.data ?? '');
      return sendJson(res, ok ? 200 : 409, ok ? { ok: true } : { error: '终端未运行' });
    }
    if (req.method === 'POST' && action === 'terminal/resize') {
      const data = await body(req);
      terminal.resize(id, data.cols, data.rows);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && action === 'terminal/signal') {
      const data = await body(req);
      terminal.signal(id, data.signal || 'SIGINT');
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && action === 'terminal/stop') {
      terminal.stop(id);
      return sendJson(res, 200, { ok: true });
    }
  };
}
