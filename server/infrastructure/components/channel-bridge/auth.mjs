import { spawn } from 'node:child_process';

export function createChannelAuth({ onAuthorized, ensureInstalled, getChannelProxy, ensureChannelProxyUrl, bridgeEnv, hasChannelToken }) {
  const authJobs = new Map(); // channelId -> { status, authUrl, error, child, startedAt, finishedAt }
  function serializeAuthJob(job) {
    if (!job) return null;
    return {
      status: job.status,
      authUrl: job.status === 'pending' ? (job.authUrl || '') : '',
      error: job.error || '',
      startedAt: job.startedAt,
      finishedAt: job.finishedAt || null,
    };
  }

  async function startAuth(channelId) {
    const id = String(channelId || '').trim();
    if (!id) throw Object.assign(new Error('缺少频道标识'), { status: 400 });
    const existing = authJobs.get(id);
    if (existing?.child && existing.status === 'pending') {
      try { existing.child.kill(); } catch {}
    }

    const bin = await ensureInstalled();
    const proxy = await getChannelProxy(id);
    const localProxyUrl = await ensureChannelProxyUrl(id, proxy);
    const child = spawn(bin, ['--envelope', '--stream-events', 'auth', id, '--no-browser'], {
      env: bridgeEnv(localProxyUrl, id),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const job = {
      status: 'pending',
      authUrl: '',
      error: '',
      child,
      startedAt: Date.now(),
      finishedAt: null,
    };
    authJobs.set(id, job);

    return new Promise((resolve, reject) => {
      let settled = false;
      let stdoutBuf = '';
      let stderrBuf = '';

      const finishResolve = () => {
        if (settled) return;
        settled = true;
        resolve({ channelId: id, ...serializeAuthJob(job) });
      };

      const finishReject = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8');
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const msg = JSON.parse(trimmed);
            if (msg.event === 'auth_url' && msg.url) {
              job.authUrl = msg.url;
              finishResolve();
            } else if ('ok' in msg && !msg.ok) {
              job.error = msg.error?.message || '授权失败';
            }
          } catch {
            // ignore partial JSON
          }
        }
      });

      child.stderr.on('data', (chunk) => {
        stderrBuf += chunk.toString('utf8');
      });

      child.on('error', (err) => {
        job.status = 'error';
        job.error = err.message || String(err);
        job.finishedAt = Date.now();
        job.child = null;
        finishReject(Object.assign(new Error(job.error), { status: 500 }));
      });

      child.on('close', (code) => {
        job.child = null;
        job.finishedAt = Date.now();
        if (stdoutBuf.trim()) {
          try {
            const msg = JSON.parse(stdoutBuf.trim());
            if (msg && 'ok' in msg && !msg.ok) {
              job.error = msg.error?.message || job.error;
            }
          } catch {}
        }
        if (code === 0 && job.status === 'pending' && authJobs.get(id) === job) {
          job.status = 'done';
          onAuthorized(id);
          finishResolve();
        } else {
          if (job.status !== 'cancelled') {
            job.status = 'error';
            job.error = job.error || stderrBuf.trim() || `授权进程退出 (code ${code})`;
          }
          finishReject(Object.assign(new Error(job.error || '授权失败'), { status: 400 }));
        }
      });

      setTimeout(() => {
        if (!settled && job.status === 'pending') {
          finishResolve();
        }
      }, 4000);
    });
  }

  async function getAuthStatus(channelId) {
    const id = String(channelId || '').trim();
    const job = authJobs.get(id);
    return {
      channelId: id,
      authorized: await hasChannelToken(id),
      authJob: serializeAuthJob(job),
    };
  }

  function cancelAuth(channelId) {
    const id = String(channelId || '').trim();
    const job = authJobs.get(id);
    if (job?.child) {
      job.status = 'cancelled';
      job.error = '已取消授权';
      job.finishedAt = Date.now();
      try { job.child.kill(); } catch {}
      job.child = null;
    }
    return { channelId: id, ok: true };
  }

  return { startAuth, getAuthStatus, cancelAuth, status: id => serializeAuthJob(authJobs.get(id)) };
}
