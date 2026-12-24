import { mcpAccountConfig } from '../public/components/cloud-tools/elevenlabs-settings.js';
import { readCloudBundle } from '../public/components/cloud-tools/cloud-transfer.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  clearElevenLabsConfig,
  deleteElevenLabsAccount,
  elevenlabsAgentEnv,
  exportElevenLabsConfig,
  getElevenLabsConfig,
  importElevenLabsConfig,
  refreshElevenLabsAccounts,
  saveElevenLabsConfig,
  selectNextElevenLabsAccount,
  updateElevenLabsAccount,
  updateElevenLabsAccountProxy,
  updateElevenLabsSettings,
} from '../server/infrastructure/components/elevenlabs/accounts.mjs';
import { createElevenLabsOAuthManager } from '../server/infrastructure/components/elevenlabs/oauth.mjs';
import {
  callMcpTool,
  createHttpProxyFetch,
  createSingboxProxyPool,
  estimateCharacterCost,
  extractHy2ProxyNodes as extractCoreHy2Nodes,
  listMcpTools,
  synthesizeSpeech,
} from '../vendor/elevenlabs/core.mjs';
import { extractHy2ProxyNodes as extractSharedHy2Nodes } from '../shared/policies/proxy-config.js';

for (const key of Object.keys(process.env)) {
  if (key.startsWith('ELEVENLABS_')) delete process.env[key];
}

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-elevenlabs-test-'));
const configPath = path.join(tmpDir, 'config.json');

function makeResponse({ status = 200, json = null, body = null, headers = {} } = {}) {
  const hdrs = new Headers(headers);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: hdrs,
    async json() { return json; },
    async text() { return json !== null ? JSON.stringify(json) : String(body ?? ''); },
    async arrayBuffer() {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body ?? '');
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    },
  };
}

const NOW = Date.parse('2026-12-17T12:00:00.000Z');
const DAY = 24 * 60 * 60;
const NOW_UNIX = Math.floor(NOW / 1000);

try {
  // 1. Add multiple accounts with subscription introspection & earliest-expiry priority
  const subMocks = new Map([
    ['sk_late_000000000001', {
      tier: 'creator',
      status: 'active',
      character_count: 10000,
      character_limit: 121000,
      next_character_count_reset_unix: NOW_UNIX + 20 * DAY,
      allowed_to_extend_character_limit: false,
    }],
    ['sk_soon_000000000002', {
      tier: 'creator',
      status: 'canceled', // canceled but still valid until reset_unix!
      character_count: 21000,
      character_limit: 121000,
      next_character_count_reset_unix: NOW_UNIX + 3 * DAY,
      allowed_to_extend_character_limit: false,
    }],
    ['sk_expired_000000003', {
      tier: 'creator',
      status: 'canceled',
      character_count: 5000,
      character_limit: 121000,
      next_character_count_reset_unix: NOW_UNIX - 2 * DAY, // already past!
      allowed_to_extend_character_limit: false,
    }],
    ['sk_exhausted_0000004', {
      tier: 'creator',
      status: 'active',
      character_count: 121000,
      character_limit: 121000,
      next_character_count_reset_unix: NOW_UNIX + 1 * DAY, // expires soonest, but 0 credits!
      allowed_to_extend_character_limit: false,
    }],
    ['sk_overage_000000005', {
      tier: 'creator',
      status: 'active',
      character_count: 121000,
      character_limit: 121000,
      next_character_count_reset_unix: NOW_UNIX + 1 * DAY,
      allowed_to_extend_character_limit: true, // PAYG overage should rank AFTER included credits!
    }],
  ]);

  const mockFetch = async (url, init = {}) => {
    const key = init.headers?.['xi-api-key'];
    if (String(url).endsWith('/v1/user/subscription')) {
      if (key === 'sk_invalid_000000006') {
        return makeResponse({ status: 401, json: { detail: { status: 'invalid_api_key', message: 'Invalid API key' } } });
      }
      if (key === 'sk_scoped_0000000007') {
        return makeResponse({ status: 401, json: { detail: { status: 'missing_permissions', message: 'missing user_read' } } });
      }
      const data = subMocks.get(key);
      if (data) return makeResponse({ status: 200, json: data });
      return makeResponse({ status: 401, json: { detail: { status: 'invalid_api_key', message: 'Unknown key' } } });
    }
    if (String(url).endsWith('/v1/models')) {
      if (key === 'sk_scoped_0000000007') {
        return makeResponse({ status: 200, json: [{ model_id: 'eleven_multilingual_v2', name: 'Multilingual v2', can_do_text_to_speech: true }] });
      }
      return makeResponse({ status: 401, json: { detail: { status: 'invalid_api_key' } } });
    }
    return makeResponse({ status: 404, json: { detail: { status: 'not_found' } } });
  };

  const opts = { configPath, fetchImpl: mockFetch, now: NOW };
  await saveElevenLabsConfig({ label: 'Late-20d', apiKey: 'sk_late_000000000001' }, opts);
  await saveElevenLabsConfig({ label: 'Soon-3d', apiKey: 'sk_soon_000000000002' }, opts);
  await saveElevenLabsConfig({ label: 'Expired-Canceled', apiKey: 'sk_expired_000000003' }, opts);
  await saveElevenLabsConfig({ label: 'Exhausted-1d', apiKey: 'sk_exhausted_0000004' }, opts);
  await saveElevenLabsConfig({ label: 'Overage-1d', apiKey: 'sk_overage_000000005' }, opts);
  await saveElevenLabsConfig({ label: 'Invalid-Key', apiKey: 'sk_invalid_000000006' }, opts);
  await saveElevenLabsConfig({ label: 'Scoped-NoRead', apiKey: 'sk_scoped_0000000007' }, opts);

  const summary = getElevenLabsConfig({ configPath, now: NOW });
  assert.equal(summary.totalCount, 7);
  assert.equal(summary.usableCount, 4); // Soon-3d, Late-20d, Scoped-NoRead, Overage-1d
  assert.equal(summary.expiredCount, 2); // Expired-Canceled, Invalid-Key
  assert.equal(summary.exhaustedCount, 1); // Exhausted-1d
  assert.equal(summary.totalRemaining, 111000 + 100000); // excludes expired!

  // Priority check: earliest expiry with included credits first -> later expiry -> unknown expiry -> overage
  const usableLabels = summary.accounts.filter(a => a.usable).map(a => a.label);
  assert.deepEqual(usableLabels, ['Soon-3d', 'Late-20d', 'Scoped-NoRead', 'Overage-1d']);
  assert.equal(summary.accounts[0].priorityRank, 1);
  assert.equal(summary.accounts[0].apiKeyMasked.includes('sk_so'), true);
  assert.equal(JSON.stringify(summary).includes('sk_soon_000000000002'), false, 'raw API keys must never appear in config summary');

  // Agent env injects config file and highest-priority usable key
  const realNow = Date.now;
  Date.now = () => NOW;
  const agentEnv = elevenlabsAgentEnv({ ELEVENLABS_CONFIG_FILE: configPath });
  Date.now = realNow;
  assert.equal(agentEnv.ELEVENLABS_CONFIG_FILE, configPath);
  assert.equal(agentEnv.ELEVENLABS_API_KEY, 'sk_soon_000000000002');

  // Manual earlier expiry date on Late-20d should promote it ahead of Soon-3d!
  const lateAcc = summary.accounts.find(a => a.label === 'Late-20d');
  await updateElevenLabsAccount(lateAcc.id, { expiresAt: '2026-12-18' }, opts); // 1 day left < 3 days
  let selected = await selectNextElevenLabsAccount({ requiredChars: 500 }, opts);
  assert.equal(selected.selected.label, 'Late-20d');
  assert.equal(selected.selected.effectiveExpiresSource, 'manual');

  // Manual expiry in the past marks account expired and skips it!
  await updateElevenLabsAccount(lateAcc.id, { expiresAt: '2026-12-16' }, opts);
  selected = await selectNextElevenLabsAccount({ requiredChars: 500 }, opts);
  assert.equal(selected.selected.label, 'Soon-3d');
  const lateAfterPast = selected.summary.accounts.find(a => a.id === lateAcc.id);
  assert.equal(lateAfterPast.expired, true);
  assert.equal(lateAfterPast.usable, false);

  // Restore Late-20d manual expiry to null (reverts to subscription 20d reset)
  await updateElevenLabsAccount(lateAcc.id, { expiresAt: null }, opts);

  // 2. TTS call with automatic failover + credit deduction
  // Make Soon-3d fail with HTTP 401 quota_exceeded -> should automatically failover to Late-20d!
  const ttsCalls = [];
  const failoverFetch = async (url, init = {}) => {
    const key = init.headers?.['xi-api-key'];
    if (String(url).includes('/v1/text-to-speech/')) {
      ttsCalls.push(key);
      if (key === 'sk_soon_000000000002') {
        return makeResponse({
          status: 401,
          json: { detail: { status: 'quota_exceeded', message: 'This request exceeds your quota limit' } },
        });
      }
      if (key === 'sk_late_000000000001') {
        return makeResponse({
          status: 200,
          body: Buffer.from('FAKE_MP3_AUDIO'),
          headers: { 'content-type': 'audio/mpeg', 'character-cost': '120', 'request-id': 'req_123' },
        });
      }
    }
    return mockFetch(url, init);
  };

  const ttsResult = await synthesizeSpeech({
    text: '测试多账户自动切换和额度扣减',
    voiceId: 'voice_abc',
    configPath,
    fetchImpl: failoverFetch,
    now: NOW,
    refreshStale: false,
  });

  assert.deepEqual(ttsCalls, ['sk_soon_000000000002', 'sk_late_000000000001']);
  assert.equal(ttsResult.account.label, 'Late-20d');
  assert.equal(ttsResult.buffer.toString('utf8'), 'FAKE_MP3_AUDIO');
  assert.equal(ttsResult.characterCost, 120);

  // Verify persisted credit deduction on Late-20d and quota clamp on Soon-3d (NOT marked auth_invalid!)
  const afterTts = getElevenLabsConfig({ configPath, now: NOW });
  const lateUpdated = afterTts.accounts.find(a => a.label === 'Late-20d');
  const soonUpdated = afterTts.accounts.find(a => a.label === 'Soon-3d');
  assert.equal(lateUpdated.quota.remaining, 111000 - 120);
  assert.equal(soonUpdated.authInvalid, false, 'quota_exceeded must NOT mark API key invalid');
  assert.ok(soonUpdated.quota.remaining < 14, 'quota_exceeded clamps remaining below failed request cost');

  // 3. Stale reset-boundary auto-refresh: advance clock past Soon-3d's reset_unix -> refreshes automatically!
  const AFTER_RESET = NOW + 4 * DAY * 1000;
  let refreshedKeys = [];
  const resetFetch = async (url, init = {}) => {
    const key = init.headers?.['xi-api-key'];
    if (String(url).endsWith('/v1/user/subscription')) {
      refreshedKeys.push(key);
      if (key === 'sk_soon_000000000002') {
        return makeResponse({
          status: 200,
          json: {
            tier: 'creator',
            status: 'active',
            character_count: 0,
            character_limit: 121000,
            next_character_count_reset_unix: Math.floor(AFTER_RESET / 1000) + 30 * DAY,
          },
        });
      }
      return mockFetch(url, init);
    }
    return mockFetch(url, init);
  };
  const refreshed = await refreshElevenLabsAccounts({ onlyStale: true }, { configPath, fetchImpl: resetFetch, now: AFTER_RESET });
  assert.ok(refreshedKeys.includes('sk_soon_000000000002'));
  assert.equal(refreshed.accounts.find(a => a.label === 'Soon-3d').quota.remaining, 121000);

  // 4. Export, clear, import round-trip + delete + CLI status smoke test
  const exported = exportElevenLabsConfig({ configPath });
  assert.equal(exported.accounts.length, 7);
  clearElevenLabsConfig({ configPath });
  assert.equal(getElevenLabsConfig({ configPath, now: NOW }).totalCount, 0);

  const imported = importElevenLabsConfig({ text: JSON.stringify(exported) }, { configPath, now: NOW });
  assert.equal(imported.totalCount, 7);

  // Multi-line text import deduplicates and appends
  const lineImported = importElevenLabsConfig({
    text: 'ExtraAccount=sk_extra_000000000008\nsk_late_000000000001\n',
  }, { configPath, now: NOW });
  assert.equal(lineImported.totalCount, 8);
  assert.equal(lineImported.added, 1);

  const extraAcc = lineImported.accounts.find(a => a.label === 'ExtraAccount');
  assert.ok(extraAcc);
  const afterDel = deleteElevenLabsAccount(extraAcc.id, { configPath, now: NOW });
  assert.equal(afterDel.totalCount, 7);

  // CLI status smoke test
  const cliOut = execFileSync(process.execPath, ['vendor/elevenlabs/elevenlabs_cli.mjs', 'status', '--json'], {
    env: { ...process.env, ELEVENLABS_CONFIG_FILE: configPath },
    encoding: 'utf8',
  });
  const cliJson = JSON.parse(cliOut);
  assert.equal(cliJson.totalCount, 7);

  // 5. MCP Mode + OAuth 2.1 PKCE + Token Refresh + Earliest-Expiry MCP Failover
  const mcpConfigPath = path.join(tmpDir, 'mcp-config.json');
  const mcpCalls = [];
  const tokenRefreshCalls = [];
  const mcpFetch = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/v1/oauth/token')) {
      const form = new URLSearchParams(String(init.body || ''));
      const grant = form.get('grant_type');
      if (grant === 'authorization_code') {
        assert.ok(form.get('code_verifier'), 'PKCE code_verifier required');
        return makeResponse({
          status: 200,
          json: {
            access_token: 'oauth_acc_soon_fresh',
            refresh_token: 'oauth_ref_soon',
            expires_in: 3600,
            token_type: 'Bearer',
            scope: 'user_read text_to_speech',
          },
        });
      }
      if (grant === 'refresh_token') {
        tokenRefreshCalls.push(form.get('refresh_token'));
        return makeResponse({
          status: 200,
          json: {
            access_token: 'oauth_acc_late_refreshed',
            refresh_token: 'oauth_ref_late_v2',
            expires_in: 3600,
            token_type: 'Bearer',
          },
        });
      }
    }
    if (u.endsWith('/v1/user/subscription')) {
      const auth = init.headers?.Authorization || '';
      const key = init.headers?.['xi-api-key'] || '';
      if (auth === 'Bearer oauth_acc_soon_fresh') {
        return makeResponse({
          status: 200,
          json: { tier: 'creator', status: 'canceled', character_count: 20000, character_limit: 121000, next_character_count_reset_unix: NOW_UNIX + 2 * DAY },
        });
      }
      if (auth === 'Bearer oauth_acc_late_refreshed' || key === 'sk_mcp_late_00000001') {
        return makeResponse({
          status: 200,
          json: { tier: 'creator', status: 'active', character_count: 10000, character_limit: 121000, next_character_count_reset_unix: NOW_UNIX + 25 * DAY },
        });
      }
      return makeResponse({ status: 401, json: { detail: { status: 'invalid_api_key' } } });
    }
    if (u.endsWith('/v1/mcp') || u.endsWith('/v1/mcp-creative')) {
      const auth = init.headers?.Authorization || '';
      const body = JSON.parse(String(init.body || '{}'));
      mcpCalls.push({ auth, method: body.method, tool: body.params?.name });
      if (body.method === 'initialize') {
        return makeResponse({
          status: 200,
          headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess_1' },
          json: { jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'elevenlabs-mcp', version: '1.0' } } },
        });
      }
      if (body.method === 'notifications/initialized') {
        return makeResponse({ status: 202 });
      }
      if (body.method === 'tools/list') {
        // Return SSE response to verify Streamable HTTP text/event-stream parsing!
        const sse = `event: message\ndata: ${JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            tools: [
              { name: 'text_to_speech', description: 'TTS', inputSchema: { type: 'object', properties: { text: { type: 'string' }, voice_id: { type: 'string' }, model_id: { type: 'string' } } } },
              { name: 'generate_music', description: 'Music', inputSchema: { type: 'object', properties: { prompt: { type: 'string' } } } },
            ],
          },
        })}\n\n`;
        return makeResponse({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: sse });
      }
      if (body.method === 'tools/call') {
        if (auth === 'Bearer oauth_acc_soon_fresh' && body.params?.name === 'text_to_speech') {
          // Simulate MCP quota_exceeded tool error -> should failover to Late account (and refresh its expired access token!)
          return makeResponse({
            status: 200,
            json: { jsonrpc: '2.0', id: body.id, result: { isError: true, content: [{ type: 'text', text: 'quota_exceeded: insufficient credits' }] } },
          });
        }
        if (auth === 'Bearer oauth_acc_late_refreshed' && body.params?.name === 'text_to_speech') {
          return makeResponse({
            status: 200,
            json: { jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'audio', mimeType: 'audio/mpeg', data: Buffer.from('MCP_MP3').toString('base64') }] } },
          });
        }
        if (body.params?.name === 'generate_music') {
          return makeResponse({
            status: 200,
            json: { jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: '{"flow_url":"https://elevenlabs.io/flow/1"}' }] } },
          });
        }
      }
    }
    return makeResponse({ status: 404, json: { detail: 'not found' } });
  };

  // Switch to MCP mode
  const mcpModeCfg = updateElevenLabsSettings({ mode: 'mcp', mcpUrl: 'https://api.elevenlabs.io/v1/mcp-creative' }, { configPath: mcpConfigPath, now: NOW });
  assert.equal(mcpModeCfg.mode, 'mcp');
  assert.equal(mcpModeCfg.mcpUrl, 'https://api.elevenlabs.io/v1/mcp-creative');
  const mcpAgentEnv = elevenlabsAgentEnv({ ELEVENLABS_CONFIG_FILE: mcpConfigPath });
  assert.equal(mcpAgentEnv.ELEVENLABS_CONFIG_FILE, mcpConfigPath);
  assert.equal(mcpAgentEnv.ELEVENLABS_MODE, undefined);

  // Add an API-only account first -> in MCP mode it should be flagged as missing_oauth!
  await saveElevenLabsConfig({ label: 'MCP-Late-25d', apiKey: 'sk_mcp_late_00000001' }, { configPath: mcpConfigPath, fetchImpl: mcpFetch, now: NOW });
  let mcpSummary = getElevenLabsConfig({ configPath: mcpConfigPath, now: NOW });
  assert.equal(mcpSummary.usableCount, 0);
  assert.equal(mcpSummary.accounts[0].state, 'missing_oauth');

  // Attach an expired access_token + valid refresh_token to MCP-Late-25d
  await updateElevenLabsAccount(mcpSummary.accounts[0].id, {
    oauth: {
      access_token: 'oauth_acc_late_expired',
      refresh_token: 'oauth_ref_late_v1',
      expires_at: new Date(NOW - 60_000).toISOString(),
    },
    introspect: false,
  }, { configPath: mcpConfigPath, fetchImpl: mcpFetch, now: NOW });

  // Complete full OAuth 2.1 PKCE browser callback flow for a second account (Soon-2d)
  const oauthMgr = createElevenLabsOAuthManager({
    configPath: mcpConfigPath,
    fetchImpl: mcpFetch,
    callbackPorts: [29765, 29766, 29767],
  });
  const job = await oauthMgr.start({ label: 'MCP-Soon-2d' });
  assert.equal(job.status, 'pending');
  const authUrl = new URL(job.authUrl);
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
  const cbState = authUrl.searchParams.get('state');
  const cbResp = await fetch(`${job.redirectUri}?code=test_code_123&state=${encodeURIComponent(cbState)}`);
  assert.equal(cbResp.status, 200);
  const doneJob = oauthMgr.get(job.jobId);
  assert.equal(doneJob.status, 'completed');

  // Earliest-expiring MCP account (MCP-Soon-2d, 2 days left) should be ranked #1 ahead of MCP-Late-25d (25 days left)!
  const mcpSelected = await selectNextElevenLabsAccount({ requiredChars: 10 }, { configPath: mcpConfigPath, now: NOW });
  assert.equal(mcpSelected.selected.label, 'MCP-Soon-2d');

  // List MCP tools via SSE response
  const toolsRes = await listMcpTools({ configPath: mcpConfigPath, fetchImpl: mcpFetch, now: NOW, refreshStale: false });
  assert.equal(toolsRes.account.label, 'MCP-Soon-2d');
  assert.deepEqual(toolsRes.tools.map(t => t.name), ['text_to_speech', 'generate_music']);

  // Generic MCP tool call works
  const musicRes = await callMcpTool({ name: 'generate_music', arguments: { prompt: 'lo-fi' }, configPath: mcpConfigPath, fetchImpl: mcpFetch, now: NOW, refreshStale: false });
  assert.equal(musicRes.account.label, 'MCP-Soon-2d');

  // Synthesize speech in MCP mode: tries MCP-Soon-2d first -> hits MCP quota_exceeded -> auto-refreshes MCP-Late-25d's expired token -> succeeds without a reported cost.
  const mcpTts = await synthesizeSpeech({
    text: '1234567890',
    voiceId: 'voice_xyz',
    configPath: mcpConfigPath,
    fetchImpl: mcpFetch,
    now: NOW,
    refreshStale: false,
  });
  assert.equal(mcpTts.mode, 'mcp');
  assert.equal(mcpTts.account.label, 'MCP-Late-25d');
  assert.equal(mcpTts.buffer.toString('utf8'), 'MCP_MP3');
  assert.equal(mcpTts.characterCost, null);
  assert.equal(mcpTts.account.remaining, 111000);
  assert.deepEqual(tokenRefreshCalls, ['oauth_ref_late_v1']);

  // Export/import preserves mode, mcp_url, and oauth credentials
  const mcpExported = exportElevenLabsConfig({ configPath: mcpConfigPath });
  assert.equal(mcpExported.mode, 'mcp');
  assert.equal(mcpExported.mcp_url, 'https://api.elevenlabs.io/v1/mcp-creative');
  const target = mcpExported.accounts[0];
  target.api_key = 'excluded-key';
  const transfer = mcpAccountConfig(mcpExported, target.id);
  delete target.api_key;
  assert.equal(transfer.accounts.length, 1);
  assert.ok(!JSON.stringify(transfer).includes('excluded-key'));
  assert.throws(() => mcpAccountConfig(mcpExported, 'missing'));
  assert.throws(() => readCloudBundle(JSON.stringify(transfer)));
  const bundle = readCloudBundle(JSON.stringify({ format: 'fox-cloud-v1', providers: { elevenlabs: transfer } }));
  const destination = path.join(tmpDir, 'other-computer.json');
  const migrate = () => importElevenLabsConfig({ text: JSON.stringify(bundle.elevenlabs) }, { configPath: destination, now: NOW });
  assert.equal(migrate().added, 1);
  assert.equal(migrate().updated, 1);
  const restored = exportElevenLabsConfig({ configPath: destination });
  assert.equal(restored.mode, 'mcp');
  assert.equal(restored.accounts.length, 1);
  assert.deepEqual(restored.accounts[0].oauth, target.oauth);
  assert.deepEqual(restored.accounts[0].proxy, target.proxy);
  assert.ok(mcpExported.accounts.every(a => a.oauth?.refresh_token));
  clearElevenLabsConfig({ configPath: mcpConfigPath });
  const mcpReimported = importElevenLabsConfig({ text: JSON.stringify(mcpExported) }, { configPath: mcpConfigPath, now: NOW });
  assert.equal(mcpReimported.mode, 'mcp');
  assert.equal(mcpReimported.totalCount, 2);

  // 6. Legacy /v1/mcp auto-migrates to /v1/mcp-creative, ELEVENLABS_MCP_URL overrides config,
  //    paginated tools/list (nextCursor), and async creative_generate_speech flow polling!
  const creativeConfigPath = path.join(tmpDir, 'creative-mcp-config.json');
  await fs.writeFile(creativeConfigPath, JSON.stringify({
    mode: 'mcp',
    mcp_url: 'https://api.elevenlabs.io/v1/mcp',
    accounts: [{
      id: 'el_creative_1',
      label: 'Cz',
      oauth: {
        access_token: 'oauth_creative_tok',
        refresh_token: 'oauth_creative_ref',
        expires_at: new Date(NOW + 3600_000).toISOString(),
      },
      quota: {
        checked_at: new Date(NOW).toISOString(),
        tier: 'creator',
        status: 'active',
        character_count: 0,
        character_limit: 131000,
        remaining: 131000,
        next_reset_unix: NOW_UNIX + 30 * DAY,
      },
      enabled: true,
    }],
  }), 'utf8');

  const migratedCfg = getElevenLabsConfig({ configPath: creativeConfigPath, now: NOW });
  assert.equal(migratedCfg.mcpUrl, 'https://api.elevenlabs.io/v1/mcp-creative');

  const envOverrideCfg = getElevenLabsConfig({
    configPath: creativeConfigPath,
    env: { ELEVENLABS_MCP_URL: 'https://custom.elevenlabs.example/v1/mcp-creative' },
    now: NOW,
  });
  assert.equal(envOverrideCfg.mcpUrl, 'https://custom.elevenlabs.example/v1/mcp-creative');

  let pollCount = 0;
  let capturedSpeechArgs = null;
  let serverCount = 4;
  let paidCalls = 0;
  const balanceHeaders = [];
  const creativeFetch = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/v1/user/subscription')) {
      balanceHeaders.push(init.headers.Authorization);
      if (serverCount === null) throw new Error('offline');
      return makeResponse({ status: 200, json: { character_count: serverCount, character_limit: 131000 } });
    }
    if (u === 'https://api.elevenlabs.io/v1/mcp-creative') {
      const body = JSON.parse(String(init.body || '{}'));
      if (body.method === 'initialize') {
        return makeResponse({
          status: 200,
          json: { jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'elevencreative', version: '0.1.0' } } },
        });
      }
      if (body.method === 'notifications/initialized') return makeResponse({ status: 202 });
      if (body.method === 'tools/list') {
        if (!body.params?.cursor) {
          return makeResponse({
            status: 200,
            json: {
              jsonrpc: '2.0',
              id: body.id,
              result: {
                tools: [{ name: 'agents_list', description: 'List agents', inputSchema: { type: 'object', properties: {} } }],
                nextCursor: 'page2',
              },
            },
          });
        }
        return makeResponse({
          status: 200,
          json: {
            jsonrpc: '2.0',
            id: body.id,
            result: {
              tools: [
                {
                  name: 'creative_generate_speech',
                  description: 'Generate speech',
                  inputSchema: {
                    type: 'object',
                    properties: {
                      prompt: { type: 'string' },
                      voice_id: { type: 'string' },
                      model_id: { type: 'string', enum: ['eleven_v4', 'eleven_multilingual_v2', 'eleven_flash_v2_5'] },
                      generations_count: { type: 'integer' },
                    },
                  },
                },
                { name: 'creative_get_flow_run_status', description: 'Poll flow', inputSchema: { type: 'object', properties: {} } },
              ],
            },
          },
        });
      }
      if (body.method === 'tools/call') {
        if (body.params?.name === 'creative_generate_speech') {
          paidCalls++;
          capturedSpeechArgs = body.params.arguments;
          return makeResponse({
            status: 200,
            json: {
              jsonrpc: '2.0',
              id: body.id,
              result: {
                isError: false,
                structuredContent: {
                  flow_id: 'flow_1',
                  session_ids: ['sess_1'],
                  poll_after_seconds: 0.01,
                },
              },
            },
          });
        }
        if (body.params?.name === 'creative_get_flow_run_status') {
          pollCount++;
          return makeResponse({
            status: 200,
            json: {
              jsonrpc: '2.0',
              id: body.id,
              result: {
                isError: false,
                structuredContent: {
                  all_completed: true,
                  has_failures: false,
                  generations: [{ id: 'gen_1', status: 'completed', price: { credits: 4 } }],
                  generation_links: [{ generation_id: 'gen_1', download_url: 'https://elevenlabsusercontent.com/test/audio.mp3' }],
                },
              },
            },
          });
        }
      }
    }
    if (u === 'https://elevenlabsusercontent.com/test/audio.mp3') {
      return makeResponse({ status: 200, headers: { 'content-type': 'audio/mpeg' }, body: Buffer.from('CREATIVE_FLOW_MP3') });
    }
    return makeResponse({ status: 404, json: { detail: 'not found' } });
  };

  const paginatedTools = await listMcpTools({ configPath: creativeConfigPath, fetchImpl: creativeFetch, now: NOW, refreshStale: false });
  assert.deepEqual(paginatedTools.tools.map(t => t.name), ['creative_generate_speech', 'creative_get_flow_run_status']);

  const allToolsWithAgents = await listMcpTools({ configPath: creativeConfigPath, includeAgents: true, fetchImpl: creativeFetch, now: NOW, refreshStale: false });
  assert.deepEqual(allToolsWithAgents.tools.map(t => t.name), ['creative_generate_speech', 'creative_get_flow_run_status', 'agents_list']);

  const creativeTts = await synthesizeSpeech({
    text: 'Hello Creative',
    voiceId: 'o8RPwMoeJ5hCQzvR8SAp',
    modelId: 'eleven_multilingual_v2',
    configPath: creativeConfigPath,
    fetchImpl: creativeFetch,
    now: NOW,
    refreshStale: false,
  });
  assert.equal(capturedSpeechArgs.generations_count, 1);
  assert.equal(capturedSpeechArgs.voice_id, 'o8RPwMoeJ5hCQzvR8SAp');
  assert.equal(pollCount, 1);
  assert.equal(creativeTts.buffer.toString('utf8'), 'CREATIVE_FLOW_MP3');
  assert.equal(creativeTts.characterCost, 4);

  assert.equal(creativeTts.account.remaining, 130996);
  assert.deepEqual(balanceHeaders, ['Bearer oauth_creative_tok']);
  assert.equal(estimateCharacterCost('1234567890', 'eleven_v4', 'mcp'), 10);
  assert.equal(estimateCharacterCost('1234567890', 'eleven_flash_v2_5', 'mcp'), 10);

  // Reproduce mcp-call --chars followed by repeated async status polls.
  const invoke = (name, requiredChars = 0) => callMcpTool({
    name, requiredChars, deductChars: requiredChars > 0, arguments: {},
    configPath: creativeConfigPath, fetchImpl: creativeFetch, now: NOW, refreshStale: false,
  });
  const submitted = await invoke('creative_generate_speech', 3266);
  assert.equal(submitted.account.remaining, 130996);
  serverCount += 1627;
  for (let i = 0; i < 2; i++) {
    const done = await invoke('creative_get_flow_run_status');
    assert.equal(done.account.remaining, 129369);
  }
  assert.equal(JSON.parse(await fs.readFile(creativeConfigPath)).accounts[0].quota.remaining, 129369);
  serverCount = null;
  const offline = await invoke('creative_generate_speech', 100);
  assert.equal(offline.account.remaining, null);
  assert.equal(paidCalls, 3, 'a failed balance lookup must not replay a paid call');
  assert.equal(JSON.parse(await fs.readFile(creativeConfigPath)).accounts[0].quota.checked_at, null);
  serverCount = 1731;
  assert.equal((await invoke('creative_get_flow_run_status')).account.remaining, 129269);

  // 10. Strict HY2 JSON parsing (both shared policy and vendor/elevenlabs/core.mjs)
  const fullSingboxJson = JSON.stringify({
    outbounds: [
      { type: 'selector', tag: 'proxy', outbounds: ['ss-ignored', 'hy2-us', 'hy2-jp'], default: 'hy2-jp' },
      { type: 'shadowsocks', tag: 'ss-ignored', server: '1.1.1.1', server_port: 8388, method: 'aes-128-gcm', password: 'ss_secret_password' },
      { type: 'hysteria2', tag: 'hy2-us', server: 'us.example.com', server_port: 8443, password: 'secret_us_password', tls: { enabled: true, server_name: 'us.example.com' } },
      { type: 'hysteria2', tag: 'hy2-jp', server: 'jp.example.com', server_port: 443, password: 'secret_jp_password', tls: { enabled: true, server_name: 'jp.example.com' } },
      { type: 'direct', tag: 'direct' },
    ],
  });
  for (const parseFn of [extractSharedHy2Nodes, extractCoreHy2Nodes]) {
    const parsedNodes = parseFn(fullSingboxJson);
    assert.equal(parsedNodes.length, 2, 'must extract only hysteria2 nodes and ignore shadowsocks/direct');
    assert.equal(parsedNodes[0].label, 'hy2-jp', 'selector default HY2 node should come first');
    assert.equal(parsedNodes[0].outbound.tag, 'proxy-out');
    assert.equal(parsedNodes[1].label, 'hy2-us');
    assert.throws(() => parseFn('hy2://pass@host:443'), /仅支持导入 HY2 JSON/);
    assert.throws(() => parseFn(JSON.stringify({ type: 'shadowsocks', server: '1.1.1.1', server_port: 8388, method: 'aes-128-gcm', password: 'pw' })), /HY2/);
  }

  // 11. MCP workflow: shell -> attach HY2 proxy -> pause blocks direct -> OAuth callback & introspection go through account proxy & sync real name
  const proxyConfigPath = path.join(tmpDir, 'proxy-flow-config.json');
  updateElevenLabsSettings({ mode: 'mcp' }, { configPath: proxyConfigPath, now: NOW });

  const shellCreated = await saveElevenLabsConfig({ shell: true }, { configPath: proxyConfigPath, now: NOW });
  assert.equal(shellCreated.totalCount, 1);
  assert.equal(shellCreated.usableCount, 0);
  const shellId = shellCreated.accountId;
  assert.equal(shellCreated.accounts[0].label, '待授权账户');
  assert.equal(shellCreated.accounts[0].state, 'missing_oauth');
  assert.equal(shellCreated.accounts[0].statusText, '待配代理');
  assert.equal(shellCreated.accounts[0].proxy.configured, false);

  const hy2Outbound = {
    type: 'hysteria2',
    tag: 'us-hy2',
    server: 'us-proxy.example.com',
    server_port: 8443,
    password: 'super_secret_hy2_password',
    tls: { enabled: true, server_name: 'us-proxy.example.com' },
  };
  let checkedOutbounds = [];
  const mockCheckProxy = async (ob) => { checkedOutbounds.push(ob); };

  const afterProxy = await updateElevenLabsAccountProxy(
    shellId,
    { json: JSON.stringify(hy2Outbound) },
    { configPath: proxyConfigPath, checkProxy: mockCheckProxy, now: NOW },
  );
  assert.equal(checkedOutbounds.length, 1);
  assert.equal(afterProxy.accounts[0].proxy.configured, true);
  assert.equal(afterProxy.accounts[0].proxy.enabled, true);
  assert.equal(afterProxy.accounts[0].proxy.label, 'us-hy2');
  assert.equal(afterProxy.accounts[0].statusText, '待授权');
  assert.equal(JSON.stringify(afterProxy).includes('super_secret_hy2_password'), false, 'proxy password must never leak to UI view');

  // Pausing proxy must block OAuth start and mark account proxy_disabled (no direct fallback!)
  const afterPause = await updateElevenLabsAccountProxy(shellId, { enabled: false }, { configPath: proxyConfigPath, now: NOW });
  assert.equal(afterPause.accounts[0].state, 'proxy_disabled');
  assert.equal(afterPause.accounts[0].usable, false);

  const directLeakCalls = [];
  const proxiedCalls = [];
  const directForbiddenFetch = async (url) => {
    directLeakCalls.push(String(url));
    throw new Error(`Direct connection leaked to ${url}`);
  };
  const proxiedOAuthFetch = async (url, init = {}) => {
    const u = String(url);
    proxiedCalls.push(u);
    if (u.includes('/oauth/token')) {
      return makeResponse({ status: 200, json: { access_token: 'el_proxied_tok', refresh_token: 'el_proxied_ref', expires_in: 3600 } });
    }
    if (u.endsWith('/v1/user')) {
      return makeResponse({ status: 200, json: { first_name: 'Alice', email: 'alice@example.com' } });
    }
    if (u.endsWith('/v1/user/subscription')) {
      return makeResponse({
        status: 200,
        json: { tier: 'creator', status: 'active', character_count: 500, character_limit: 100000, next_character_count_reset_unix: NOW_UNIX + 12 * DAY },
      });
    }
    return makeResponse({ status: 404, json: { detail: 'not found' } });
  };

  const proxiedOAuthMgr = createElevenLabsOAuthManager({
    configPath: proxyConfigPath,
    fetchImpl: directForbiddenFetch,
    proxyResolver: async (acc) => {
      assert.equal(acc.id, shellId);
      assert.equal(acc.proxy.outbound.server, 'us-proxy.example.com');
      return proxiedOAuthFetch;
    },
    callbackPorts: [29876, 29877],
  });

  await assert.rejects(() => proxiedOAuthMgr.start({ accountId: shellId }), /代理已暂停/);

  // Re-enable proxy and run OAuth -> token exchange, /v1/user auto-name sync, and /v1/user/subscription must all go through account proxy
  await updateElevenLabsAccountProxy(shellId, { enabled: true }, { configPath: proxyConfigPath, now: NOW });
  const oauthJob = await proxiedOAuthMgr.start({ accountId: shellId });
  const authUrlObj = new URL(oauthJob.authUrl);
  const proxiedCbResp = await fetch(`${oauthJob.redirectUri}?code=proxied_code&state=${encodeURIComponent(authUrlObj.searchParams.get('state'))}`);
  assert.equal(proxiedCbResp.status, 200);
  const proxiedDoneJob = proxiedOAuthMgr.get(oauthJob.jobId);
  assert.equal(proxiedDoneJob.status, 'completed');
  assert.equal(directLeakCalls.length, 0, 'zero direct requests allowed when account has HY2 proxy');
  assert.equal(proxiedCalls.some(u => u.includes('/oauth/token')), true);
  assert.equal(proxiedCalls.some(u => u.endsWith('/v1/user')), true);
  assert.equal(proxiedCalls.some(u => u.endsWith('/v1/user/subscription')), true);
  const syncedAcc = proxiedDoneJob.config.accounts.find(a => a.id === shellId);
  assert.equal(syncedAcc.label, 'Alice', 'shell account default label must sync to real user name on OAuth');
  assert.equal(syncedAcc.usable, true);
  assert.equal(syncedAcc.quota.remaining, 99500);

  const brokenPath = path.join(tmpDir, 'broken-proxy.json');
  await fs.writeFile(brokenPath, JSON.stringify({ accounts: [{ api_key: 'test', proxy: { outbound: {} } }] }));
  assert.throws(() => getElevenLabsConfig({ configPath: brokenPath }), /HY2|hysteria2/i);

  const pool = createSingboxProxyPool({ resolveBinary: async () => process.execPath });
  const pendingAccount = { id: 'cancel', proxy: { outbound: hy2Outbound } };
  const first = pool.ensureProxyUrl(pendingAccount);
  const second = pool.ensureProxyUrl(pendingAccount);
  pool.stopAccount(pendingAccount.id);
  await Promise.all([first, second].map(task => assert.rejects(task, /启动已取消/)));

  // 12. API mode direct add with HY2 proxy (no shell required) + real local HTTP proxy forwarding check
  const targetServer = http.createServer((req, res) => {
    if (req.url === '/v1/user/subscription') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        tier: 'creator',
        status: 'active',
        character_count: 1000,
        character_limit: 50000,
        next_character_count_reset_unix: NOW_UNIX + 5 * DAY,
      }));
      return;
    }
    if (req.url?.startsWith('/v1/text-to-speech/')) {
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'character-cost': '5' });
      res.end(Buffer.from('PROXIED_API_MP3'));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => targetServer.listen(0, '127.0.0.1', resolve));
  const targetPort = targetServer.address().port;

  let proxyHits = 0;
  const localHttpProxy = http.createServer((req, res) => {
    proxyHits++;
    const upstream = new URL(req.url);
    const fwd = http.request({
      hostname: upstream.hostname,
      port: upstream.port,
      path: `${upstream.pathname}${upstream.search}`,
      method: req.method,
      headers: req.headers,
    }, upRes => {
      res.writeHead(upRes.statusCode || 502, upRes.headers);
      upRes.pipe(res);
    });
    req.pipe(fwd);
  });
  await new Promise(resolve => localHttpProxy.listen(0, '127.0.0.1', resolve));
  const proxyPort = localHttpProxy.address().port;

  try {
    const apiProxyCfgPath = path.join(tmpDir, 'api-proxy-config.json');
    const localProxyResolver = async () => createHttpProxyFetch(`http://127.0.0.1:${proxyPort}`);
    const apiAdded = await saveElevenLabsConfig(
      {
        label: 'API-HY2',
        apiKey: 'sk_api_hy2_000000001',
        mode: 'api',
        baseUrl: `http://127.0.0.1:${targetPort}`,
        proxy: { label: 'jp-hy2', outbound: hy2Outbound, enabled: true },
      },
      {
        configPath: apiProxyCfgPath,
        fetchImpl: directForbiddenFetch,
        proxyResolver: localProxyResolver,
        checkProxy: mockCheckProxy,
        now: NOW,
      },
    );
    assert.equal(apiAdded.accounts[0].proxy.configured, true);
    assert.equal(elevenlabsAgentEnv({ ELEVENLABS_CONFIG_FILE: apiProxyCfgPath }).ELEVENLABS_API_KEY, undefined);
    assert.equal(apiAdded.accounts[0].quota.remaining, 49000);
    assert.equal(proxyHits, 1);

    const apiProxiedTts = await synthesizeSpeech({
      text: 'Hello',
      mode: 'api',
      configPath: apiProxyCfgPath,
      fetchImpl: directForbiddenFetch,
      proxyResolver: localProxyResolver,
      refreshStale: false,
      now: NOW,
    });
    assert.equal(apiProxiedTts.buffer.toString('utf8'), 'PROXIED_API_MP3');
    assert.equal(proxyHits, 2);
    assert.equal(directLeakCalls.length, 0);

    // Export & import preserves account HY2 proxy
    const exportedProxyCfg = exportElevenLabsConfig({ configPath: apiProxyCfgPath });
    assert.equal(exportedProxyCfg.accounts[0].proxy.outbound.server, 'us-proxy.example.com');
    const reimportedPath = path.join(tmpDir, 'api-proxy-reimport.json');
    const reimported = importElevenLabsConfig({ text: JSON.stringify(exportedProxyCfg) }, { configPath: reimportedPath, now: NOW });
    assert.equal(reimported.accounts[0].proxy.configured, true);
    assert.equal(reimported.accounts[0].proxy.label, 'jp-hy2');
  } finally {
    targetServer.close();
    localHttpProxy.close();
  }

  console.log('PASS: elevenlabs multi-account API + MCP, OAuth PKCE, token refresh, quota introspection, expiry priority, failover, pagination, async creative flow, per-account HY2 proxy, import/export, and CLI');
} finally {
  await fs.rm(tmpDir, { recursive: true, force: true });
}
