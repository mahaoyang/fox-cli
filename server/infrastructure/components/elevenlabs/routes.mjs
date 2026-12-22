import {
  MCP_PROTOCOL_VERSION,
  callMcpTool,
  generateSoundEffect,
  listMcpTools,
  listModels,
  listVoices,
  normalizeOAuth,
  synthesizeSpeech,
} from '../../../../vendor/elevenlabs/core.mjs';
import {
  getElevenLabsConfig,
  updateElevenLabsSettings,
  saveElevenLabsConfig,
  updateElevenLabsAccountProxy,
  updateElevenLabsAccount,
  deleteElevenLabsAccount,
  refreshElevenLabsAccounts,
  selectNextElevenLabsAccount,
  synthesizeElevenLabsPreview,
} from './accounts.mjs';
import { createElevenLabsOAuthManager } from './oauth.mjs';

function writeAudioResponse(res, audio) {
  const headers = {
    'Content-Type': audio.contentType || 'audio/mpeg',
    'Content-Length': audio.buffer.length,
    'Cache-Control': 'no-store',
  };
  if (audio.mode) headers['X-ElevenLabs-Mode'] = audio.mode;
  if (audio.account?.id) headers['X-ElevenLabs-Account-Id'] = audio.account.id;
  if (audio.account?.label) headers['X-ElevenLabs-Account-Label'] = encodeURIComponent(audio.account.label);
  if (audio.characterCost != null) headers['X-ElevenLabs-Character-Cost'] = String(audio.characterCost);
  if (audio.account?.remaining != null) headers['X-ElevenLabs-Remaining'] = String(audio.account.remaining);
  res.writeHead(200, headers);
  res.end(audio.buffer);
  return true;
}

export function createElevenLabsRoutes({
  env = process.env,
  configPath,
  fetchImpl = fetch,
  proxyPool = null,
  proxyResolver = null,
  checkProxy = null,
  singboxPath = '',
  tempDir = '',
  callbackPorts,
} = {}) {
  const opts = () => ({ env, configPath, fetchImpl, proxyPool, proxyResolver, checkProxy, singboxPath, tempDir, now: Date.now() });
  const oauthManager = createElevenLabsOAuthManager({ env, configPath, fetchImpl, proxyPool, proxyResolver, singboxPath, callbackPorts });

  return async ({ req, res, url, body, sendJson }) => {
    if (!url.pathname.startsWith('/api/elevenlabs')) return undefined;

    try {
      if (url.pathname === '/api/elevenlabs/settings' && (req.method === 'PATCH' || req.method === 'PUT')) {
        const payload = await body(req);
        return sendJson(res, 200, updateElevenLabsSettings(payload || {}, opts()));
      }
      if (url.pathname === '/api/elevenlabs/accounts' && req.method === 'GET') {
        return sendJson(res, 200, getElevenLabsConfig(opts()));
      }
      if (url.pathname === '/api/elevenlabs/accounts' && req.method === 'POST') {
        const payload = await body(req);
        return sendJson(res, 200, await saveElevenLabsConfig(payload || {}, opts()));
      }
      const proxyMatch = /^\/api\/elevenlabs\/accounts\/([^/]+)\/proxy$/.exec(url.pathname);
      if (proxyMatch && (req.method === 'PUT' || req.method === 'PATCH')) {
        const id = decodeURIComponent(proxyMatch[1]);
        const payload = await body(req);
        return sendJson(res, 200, await updateElevenLabsAccountProxy(id, payload || {}, opts()));
      }
      const accountMatch = /^\/api\/elevenlabs\/accounts\/([^/]+)$/.exec(url.pathname);
      if (accountMatch) {
        const id = decodeURIComponent(accountMatch[1]);
        if (req.method === 'PATCH' || req.method === 'PUT') {
          const payload = await body(req);
          return sendJson(res, 200, await updateElevenLabsAccount(id, payload || {}, opts()));
        }
        if (req.method === 'DELETE') {
          return sendJson(res, 200, deleteElevenLabsAccount(id, opts()));
        }
      }
      if (url.pathname === '/api/elevenlabs/oauth/start' && req.method === 'POST') {
        const payload = await body(req).catch(() => ({}));
        return sendJson(res, 200, await oauthManager.start(payload || {}));
      }
      const oauthJobMatch = /^\/api\/elevenlabs\/oauth\/jobs\/([^/]+)(\/cancel)?$/.exec(url.pathname);
      if (oauthJobMatch) {
        const jobId = decodeURIComponent(oauthJobMatch[1]);
        const isCancel = Boolean(oauthJobMatch[2]);
        if (isCancel && req.method === 'POST') {
          return sendJson(res, 200, oauthManager.cancel(jobId));
        }
        if (!isCancel && req.method === 'GET') {
          const job = oauthManager.get(jobId);
          if (!job) return sendJson(res, 404, { error: 'OAuth 授权任务不存在' });
          return sendJson(res, 200, job);
        }
      }
      if (url.pathname === '/api/elevenlabs/oauth/token' && req.method === 'POST') {
        const payload = await body(req);
        const oauthPayload = normalizeOAuth({
          access_token: payload?.accessToken ?? payload?.access_token,
          refresh_token: payload?.refreshToken ?? payload?.refresh_token,
          expires_at: payload?.tokenExpiresAt ?? payload?.expires_at ?? null,
          client_id: payload?.clientId ?? payload?.client_id ?? '',
          obtained_at: new Date().toISOString(),
          invalid: false,
          error: null,
        });
        if (!oauthPayload) {
          return sendJson(res, 400, { error: '请填写有效的 MCP OAuth Access Token 或 Refresh Token' });
        }
        if (payload?.accountId) {
          return sendJson(res, 200, await updateElevenLabsAccount(
            payload.accountId,
            { oauth: oauthPayload, introspect: payload?.introspect !== false },
            opts(),
          ));
        }
        return sendJson(res, 200, await saveElevenLabsConfig(
          {
            label: payload?.label || 'MCP 账户',
            oauth: oauthPayload,
            expiresAt: payload?.expiresAt,
            introspect: payload?.introspect !== false,
          },
          opts(),
        ));
      }
      if (url.pathname === '/api/elevenlabs/refresh' && req.method === 'POST') {
        const payload = await body(req).catch(() => ({}));
        return sendJson(res, 200, await refreshElevenLabsAccounts(payload || {}, opts()));
      }
      if (url.pathname === '/api/elevenlabs/select' && req.method === 'POST') {
        const payload = await body(req).catch(() => ({}));
        return sendJson(res, 200, await selectNextElevenLabsAccount(payload || {}, opts()));
      }
      if (url.pathname === '/api/elevenlabs/mcp/tools' && req.method === 'GET') {
        const accountId = url.searchParams.get('accountId') || null;
        const includeAgents = url.searchParams.get('includeAgents') === '1' || url.searchParams.get('includeAgents') === 'true';
        return sendJson(res, 200, await listMcpTools({ accountId, includeAgents, ...opts() }));
      }
      if (url.pathname === '/api/elevenlabs/mcp/call' && req.method === 'POST') {
        const payload = await body(req);
        return sendJson(res, 200, await callMcpTool({ ...(payload || {}), ...opts() }));
      }
      if (url.pathname === '/api/elevenlabs/mcp' && req.method === 'POST') {
        const msg = await body(req);
        if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
          return sendJson(res, 400, { error: '无效的 JSON-RPC 请求' });
        }
        if (msg.id === undefined || msg.id === null) {
          res.writeHead(202).end();
          return true;
        }
        if (msg.method === 'initialize') {
          return sendJson(res, 200, {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: MCP_PROTOCOL_VERSION,
              capabilities: { tools: {} },
              serverInfo: { name: 'fox-elevenlabs-pool', version: '1.0.0' },
            },
          });
        }
        if (msg.method === 'ping') {
          return sendJson(res, 200, { jsonrpc: '2.0', id: msg.id, result: {} });
        }
        if (msg.method === 'tools/list') {
          const listed = await listMcpTools(opts());
          return sendJson(res, 200, { jsonrpc: '2.0', id: msg.id, result: { tools: listed.tools } });
        }
        if (msg.method === 'tools/call') {
          const called = await callMcpTool({
            name: msg.params?.name,
            arguments: msg.params?.arguments || {},
            ...opts(),
          });
          return sendJson(res, 200, { jsonrpc: '2.0', id: msg.id, result: called.result });
        }
        return sendJson(res, 200, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } });
      }
      if (url.pathname === '/api/elevenlabs/voices' && req.method === 'GET') {
        const accountId = url.searchParams.get('accountId') || null;
        const mode = url.searchParams.get('mode') || null;
        return sendJson(res, 200, await listVoices({ mode, accountId, ...opts() }));
      }
      if (url.pathname === '/api/elevenlabs/models' && req.method === 'GET') {
        const accountId = url.searchParams.get('accountId') || null;
        return sendJson(res, 200, await listModels({ accountId, ...opts() }));
      }
      if (url.pathname === '/api/elevenlabs/preview' && req.method === 'POST') {
        const payload = await body(req);
        const audio = await synthesizeElevenLabsPreview(payload || {}, opts());
        return writeAudioResponse(res, audio);
      }
      if (url.pathname === '/api/elevenlabs/tts' && req.method === 'POST') {
        const payload = await body(req);
        const audio = await synthesizeSpeech({ ...(payload || {}), ...opts() });
        return writeAudioResponse(res, audio);
      }
      if (url.pathname === '/api/elevenlabs/sfx' && req.method === 'POST') {
        const payload = await body(req);
        const audio = await generateSoundEffect({ ...(payload || {}), ...opts() });
        return writeAudioResponse(res, audio);
      }
      return undefined;
    } catch (error) {
      const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 400;
      return sendJson(res, status, { error: error?.message || 'ElevenLabs 请求失败', ...(error?.code ? { code: error.code } : {}) });
    }
  };
}
