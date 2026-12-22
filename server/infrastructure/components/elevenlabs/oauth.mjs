import crypto from 'node:crypto';
import http from 'node:http';
import {
  DEFAULT_MCP_CLIENT_ID,
  DEFAULT_MCP_URL,
  DEFAULT_OAUTH_AUTHORIZE_URL,
  DEFAULT_OAUTH_SCOPES,
  DEFAULT_OAUTH_TOKEN_URL,
  getElevenLabsConfigPath,
  isDefaultAccountLabel,
  normalizeOAuth,
  parseElevenLabsErrorBody,
  resolveAccountFetch,
  resolveAccountStore,
} from '../../../../vendor/elevenlabs/core.mjs';
import { saveElevenLabsConfig, updateElevenLabsAccount } from './accounts.mjs';

const OAUTH_CALLBACK_PORTS = [18765, 18766, 18767, 18768, 18769];
const OAUTH_JOB_TTL_MS = 5 * 60 * 1000;

function base64Url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function listenOnAvailablePort(server, ports = OAUTH_CALLBACK_PORTS) {
  for (const port of ports) {
    try {
      await new Promise((resolve, reject) => {
        const onError = err => { server.off('listening', onListen); reject(err); };
        const onListen = () => { server.off('error', onError); resolve(); };
        server.once('error', onError);
        server.once('listening', onListen);
        server.listen(port, '127.0.0.1');
      });
      server.unref();
      return port;
    } catch (error) {
      if (error?.code !== 'EADDRINUSE' && error?.code !== 'EACCES') throw error;
    }
  }
  throw new Error(`本地 OAuth 回调端口（${ports[0]}-${ports.at(-1)}）均已被占用`);
}

function oauthResultHtml(ok, message) {
  const title = ok ? 'ElevenLabs MCP 授权成功' : 'ElevenLabs MCP 授权失败';
  const safeMsg = String(message || '').replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#161812;color:#f3f0e6;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
.card{max-width:440px;padding:24px 28px;border:1px solid #393d2e;border-radius:12px;background:#1f221a;text-align:center}
h1{font-size:18px;margin:0 0 10px;color:${ok ? '#a8d17f' : '#f08a80'}}p{font-size:14px;color:#c9c4b4;line-height:1.6;margin:0}</style></head>
<body><div class="card"><h1>${title}</h1><p>${safeMsg}</p></div></body></html>`;
}

export function createElevenLabsOAuthManager({
  env = process.env,
  configPath,
  fetchImpl = fetch,
  proxyPool = null,
  proxyResolver = null,
  singboxPath = '',
  callbackPorts = OAUTH_CALLBACK_PORTS,
} = {}) {
  const jobs = new Map();

  function cleanupJob(jobId) {
    const job = jobs.get(jobId);
    if (!job) return;
    clearTimeout(job.timer);
    if (job.server) {
      try { job.server.close(); job.server.closeAllConnections?.(); } catch { /* ignore */ }
      job.server = null;
    }
  }

  function serializeJob(job) {
    if (!job) return null;
    return {
      jobId: job.jobId,
      status: job.status,
      authUrl: job.authUrl,
      redirectUri: job.redirectUri,
      clientId: job.clientId,
      accountId: job.accountId || null,
      error: job.error || null,
      config: job.config || null,
    };
  }

  async function start({ accountId = null, label = '', expiresAt = undefined, scopes = DEFAULT_OAUTH_SCOPES, clientId: customClientId } = {}) {
    const filePath = configPath || getElevenLabsConfigPath(env);
    const store = resolveAccountStore({ env, configPath: filePath });
    const targetAccountId = accountId ? String(accountId).trim() : null;
    if (targetAccountId) {
      const targetAcc = store.accounts.find(acc => acc.id === targetAccountId);
      if (!targetAcc) {
        throw new Error('未找到指定的 ElevenLabs 账户');
      }
      if (targetAcc.proxy?.outbound && targetAcc.proxy.enabled === false) {
        throw new Error('该账户代理已暂停，已阻止直连；请先启用代理或清除代理');
      }
    }
    const authorizeUrl = String(env.ELEVENLABS_OAUTH_AUTHORIZE_URL || DEFAULT_OAUTH_AUTHORIZE_URL).trim();
    const tokenUrl = store.oauthTokenUrl || DEFAULT_OAUTH_TOKEN_URL;
    const clientId = String(customClientId || store.mcpClientId || DEFAULT_MCP_CLIENT_ID).trim();
    const jobId = `elo_${crypto.randomBytes(6).toString('hex')}`;
    const state = crypto.randomBytes(24).toString('hex');
    const codeVerifier = base64Url(crypto.randomBytes(32));
    const codeChallenge = base64Url(crypto.createHash('sha256').update(codeVerifier).digest());

    const job = {
      jobId,
      status: 'pending',
      authUrl: '',
      redirectUri: '',
      clientId,
      accountId: targetAccountId,
      error: null,
      config: null,
      server: null,
      timer: null,
    };

    const server = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        if (reqUrl.pathname !== '/callback') {
          res.writeHead(404).end('Not found');
          return;
        }
        const err = reqUrl.searchParams.get('error');
        const errDesc = reqUrl.searchParams.get('error_description');
        const returnedState = reqUrl.searchParams.get('state');
        const code = reqUrl.searchParams.get('code');

        if (err) {
          job.status = 'error';
          job.error = errDesc || `ElevenLabs 拒绝了授权（${err}）`;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(oauthResultHtml(false, job.error));
          cleanupJob(jobId);
          return;
        }
        if (!code || returnedState !== state) {
          job.status = 'error';
          job.error = 'OAuth 回调缺少授权码或 state 校验失败';
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(oauthResultHtml(false, job.error));
          cleanupJob(jobId);
          return;
        }

        const latestStore = resolveAccountStore({ env, configPath: filePath });
        const targetAcc = job.accountId ? latestStore.accounts.find(acc => acc.id === job.accountId) : null;
        if (job.accountId && !targetAcc) {
          job.status = 'error';
          job.error = '目标 ElevenLabs 账户已不存在';
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(oauthResultHtml(false, job.error));
          cleanupJob(jobId);
          return;
        }
        const accountFetch = await resolveAccountFetch(targetAcc, {
          fetchImpl,
          proxyPool,
          proxyResolver,
          env,
          singboxPath,
        });

        const form = new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: job.redirectUri,
          client_id: clientId,
          code_verifier: codeVerifier,
          resource: store.mcpUrl || DEFAULT_MCP_URL,
        });

        const tokenResp = await accountFetch(tokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          body: form.toString(),
          signal: AbortSignal.timeout(20000),
        });
        if (!tokenResp.ok) {
          const parsed = await parseElevenLabsErrorBody(tokenResp);
          job.status = 'error';
          job.error = parsed.message || `换取 OAuth Token 失败（HTTP ${tokenResp.status}）`;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(oauthResultHtml(false, job.error));
          cleanupJob(jobId);
          return;
        }

        const tokenData = await tokenResp.json();
        const now = Date.now();
        const expiresIn = Number(tokenData.expires_in);
        const oauthPayload = normalizeOAuth({
          access_token: tokenData.access_token,
          refresh_token: tokenData.refresh_token || '',
          token_type: tokenData.token_type || 'Bearer',
          scope: tokenData.scope || (Array.isArray(scopes) ? scopes.join(' ') : String(scopes || '')),
          expires_at: Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(now + expiresIn * 1000).toISOString() : null,
          client_id: clientId,
          obtained_at: new Date(now).toISOString(),
          invalid: false,
          error: null,
        });

        if (!oauthPayload) {
          job.status = 'error';
          job.error = 'OAuth 令牌响应缺少 access_token';
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(oauthResultHtml(false, job.error));
          cleanupJob(jobId);
          return;
        }

        let resolvedLabel = String(label || '').trim();
        const shouldSyncLabel = !resolvedLabel && (!targetAcc || isDefaultAccountLabel(targetAcc.label));
        if (shouldSyncLabel && oauthPayload.access_token) {
          try {
            const userResp = await accountFetch(`${store.baseUrl}/v1/user`, {
              method: 'GET',
              headers: { Authorization: `Bearer ${oauthPayload.access_token}`, Accept: 'application/json' },
              signal: AbortSignal.timeout(8000),
            });
            if (userResp.ok) {
              const user = await userResp.json();
              const name = String(user?.first_name || '').trim();
              const email = String(user?.email || '').trim();
              resolvedLabel = name || (email ? email.split('@')[0] : '');
            }
          } catch { /* ignore best-effort profile lookup */ }
        }

        let updated;
        if (job.accountId) {
          updated = await updateElevenLabsAccount(
            job.accountId,
            {
              ...(resolvedLabel ? { label: resolvedLabel } : {}),
              oauth: oauthPayload,
              introspect: true,
            },
            { env, configPath: filePath, fetchImpl, proxyPool, proxyResolver, singboxPath, now },
          );
        } else {
          updated = await saveElevenLabsConfig(
            { label: resolvedLabel || 'ElevenLabs 账户', oauth: oauthPayload, expiresAt, introspect: true },
            { env, configPath: filePath, fetchImpl, proxyPool, proxyResolver, singboxPath, now },
          );
          job.accountId = updated.accountId;
        }

        job.status = 'completed';
        job.config = updated;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
          oauthResultHtml(true, '授权已完成，可关闭此页面并返回 Fox CLI 设置查看额度与优先级。'),
        );
        cleanupJob(jobId);
      } catch (error) {
        job.status = 'error';
        job.error = error?.message || 'OAuth 回调处理失败';
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' }).end(oauthResultHtml(false, job.error));
        }
        cleanupJob(jobId);
      }
    });

    const port = await listenOnAvailablePort(server, callbackPorts);
    job.server = server;
    job.redirectUri = `http://127.0.0.1:${port}/callback`;

    const auth = new URL(authorizeUrl);
    auth.searchParams.set('response_type', 'code');
    auth.searchParams.set('client_id', clientId);
    auth.searchParams.set('redirect_uri', job.redirectUri);
    auth.searchParams.set('scope', Array.isArray(scopes) ? scopes.join(' ') : String(scopes || DEFAULT_OAUTH_SCOPES.join(' ')));
    auth.searchParams.set('state', state);
    auth.searchParams.set('code_challenge', codeChallenge);
    auth.searchParams.set('code_challenge_method', 'S256');
    auth.searchParams.set('resource', store.mcpUrl || DEFAULT_MCP_URL);
    job.authUrl = auth.toString();

    job.timer = setTimeout(() => {
      if (job.status === 'pending') {
        job.status = 'expired';
        job.error = 'OAuth 授权超时（5 分钟内未完成）';
      }
      cleanupJob(jobId);
    }, OAUTH_JOB_TTL_MS);
    job.timer.unref?.();

    jobs.set(jobId, job);
    return serializeJob(job);
  }

  function get(jobId) {
    return serializeJob(jobs.get(String(jobId || '').trim()));
  }

  function cancel(jobId) {
    const job = jobs.get(String(jobId || '').trim());
    if (!job) return { ok: true, status: 'cancelled' };
    if (job.status === 'pending') {
      job.status = 'cancelled';
      job.error = '已取消授权';
    }
    cleanupJob(job.jobId);
    return serializeJob(job);
  }

  return { start, get, cancel };
}
