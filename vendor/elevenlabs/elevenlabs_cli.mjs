#!/usr/bin/env node
/**
 * ElevenLabs multi-account CLI tool (supports both MCP 50%-off mode and direct REST API mode).
 *
 * Features:
 *   - Respects configured mode (mcp | api) from Fox Settings (~/.config/elevenlabs/config.json)
 *   - Multi-account pool with automatic quota & expiry introspection (GET /v1/user/subscription)
 *   - Prioritizes earliest-expiring / earliest-resetting usable account
 *   - Automatic OAuth refresh_token renewal and cross-account failover
 *   - Single TTS, batch TTS (with content-hash cache), SFX, voices/models, raw REST request,
 *     MCP tools listing, MCP tool invocation, and local stdio MCP proxy (`mcp-serve`)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {
  DEFAULT_MODEL_ID,
  DEFAULT_OUTPUT_FORMAT,
  DEFAULT_VOICE_ID,
  MCP_PROTOCOL_VERSION,
  buildConfigSummary,
  callMcpTool,
  closeDefaultProxyPool,
  generateSoundEffect,
  listMcpTools,
  listModels,
  listVoices,
  performElevenLabsRequest,
  refreshAccounts,
  resolveAccountStore,
  synthesizeSpeech,
} from './core.mjs';

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      args._.push(token);
      continue;
    }
    const eq = token.indexOf('=');
    if (eq !== -1) {
      args[token.slice(2, eq)] = token.slice(eq + 1);
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      args[key] = true;
    } else {
      args[key] = next;
      i++;
    }
  }
  return args;
}

function buildVoiceSettings(args) {
  const settings = {};
  if (args.stability !== undefined) settings.stability = Number(args.stability);
  if (args.similarity !== undefined) settings.similarity_boost = Number(args.similarity);
  if (args.style !== undefined) settings.style = Number(args.style);
  if (args.speed !== undefined) settings.speed = Number(args.speed);
  if (args['speaker-boost'] !== undefined) settings.use_speaker_boost = args['speaker-boost'] !== 'false';
  return Object.keys(settings).length ? settings : undefined;
}

function printHelp() {
  console.log(`ElevenLabs 多账户 CLI 工具（支持 MCP 5折积分 / 直连 API 双模式，优先消耗过期最早的可用账户）

用法:
  node elevenlabs_cli.mjs status [--refresh] [--mode mcp|api] [--json]
  node elevenlabs_cli.mjs voices [--mode mcp|api] [--account <id>]
  node elevenlabs_cli.mjs models [--account <id>]
  node elevenlabs_cli.mjs tts --text "文本" --out out.mp3 [--voice-id <id>] [--model <id>] [--format mp3_44100_128] [--mode mcp|api] [--account <id>]
  node elevenlabs_cli.mjs batch --script lines.json --out-dir ./tts_out [--voice-id <id>] [--model <id>] [--mode mcp|api] [--no-cache]
  node elevenlabs_cli.mjs sfx --text "rain on roof" --out rain.mp3 [--duration 5] [--mode mcp|api]
  node elevenlabs_cli.mjs mcp-tools [--account <id>]
  node elevenlabs_cli.mjs mcp-call --tool <tool_name> [--args '{"..."}'] [--chars 0] [--account <id>]
  node elevenlabs_cli.mjs mcp-serve
  node elevenlabs_cli.mjs request --method GET|POST --path /v1/... [--body '{"..."}'] [--out file] [--chars 0]
`);
}

async function cmdStatus(args) {
  const store = args.refresh
    ? await refreshAccounts({ onlyStale: false })
    : resolveAccountStore();
  const summary = buildConfigSummary(store, { mode: args.mode || undefined });
  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }
  console.log(`配置文件: ${summary.configPath}`);
  console.log(`当前模式: ${summary.mode.toUpperCase()}${summary.mode === 'mcp' ? ` (${summary.mcpUrl})` : ` (${summary.baseUrl})`}`);
  console.log(`账户总数: ${summary.totalCount} | 可用: ${summary.usableCount} | 已过期/失效: ${summary.expiredCount} | 额度耗尽: ${summary.exhaustedCount}`);
  if (summary.totalRemaining !== null) {
    console.log(`可用总剩余额度: ${summary.totalRemaining.toLocaleString()} / ${(summary.totalLimit ?? 0).toLocaleString()}`);
  }
  for (const acc of summary.accounts) {
    const rank = acc.priorityRank ? `#${acc.priorityRank}` : ' -';
    const creds = [acc.hasOAuth && 'MCP', acc.hasApiKey && 'API'].filter(Boolean).join('+') || '无凭证';
    const proxyTag = acc.proxy?.configured ? (acc.proxy.enabled ? ` [HY2:${acc.proxy.label}]` : ' [HY2已停]') : '';
    const rem = acc.quota?.remaining != null ? `${acc.quota.remaining.toLocaleString()}/${(acc.quota.characterLimit ?? 0).toLocaleString()}` : '未知额度';
    const exp = acc.effectiveExpiresAt ? `${acc.effectiveExpiresAt.slice(0, 10)}${acc.daysUntilExpiry != null ? ` (${acc.daysUntilExpiry}天)` : ''}` : '未知到期';
    const tier = acc.quota?.tier ? `[${acc.quota.tier}]` : '';
    const extra = acc.expiredReason || acc.quota?.error || '';
    console.log(`  ${rank} ${acc.label} (${creds}${acc.apiKeyMasked ? ` ${acc.apiKeyMasked}` : ''})${proxyTag} ${tier} | ${acc.statusText} | 剩余 ${rem} | 到期/重置 ${exp}${extra ? ` | ${extra}` : ''}`);
  }
}

async function cmdTts(args) {
  let text = typeof args.text === 'string' ? args.text : '';
  if (!text && typeof args['text-file'] === 'string') {
    text = fs.readFileSync(args['text-file'], 'utf8');
  }
  if (!text.trim()) throw new Error('请通过 --text 或 --text-file 提供合成文本');
  const outPath = String(args.out || '').trim();
  if (!outPath) throw new Error('请通过 --out 指定输出文件路径');

  const res = await synthesizeSpeech({
    text,
    voiceId: args['voice-id'] || DEFAULT_VOICE_ID,
    modelId: args.model || DEFAULT_MODEL_ID,
    outputFormat: args.format || DEFAULT_OUTPUT_FORMAT,
    voiceSettings: buildVoiceSettings(args),
    languageCode: args.language,
    seed: args.seed !== undefined ? Number(args.seed) : undefined,
    mode: args.mode || null,
    accountId: args.account || null,
    refreshStale: !args['no-refresh'],
  });

  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, res.buffer);
  console.log(JSON.stringify({
    ok: true,
    mode: res.mode,
    ...(res.toolName ? { toolName: res.toolName } : {}),
    out: path.resolve(outPath),
    bytes: res.buffer.length,
    characterCost: res.characterCost,
    account: res.account,
    attempted: res.attempted,
  }, null, 2));
}

async function cmdBatch(args) {
  const scriptPath = String(args.script || '').trim();
  const outDir = String(args['out-dir'] || '').trim();
  if (!scriptPath) throw new Error('请通过 --script 指定脚本文件（JSON 或按行文本）');
  if (!outDir) throw new Error('请通过 --out-dir 指定输出目录');

  const raw = fs.readFileSync(scriptPath, 'utf8').trim();
  let items;
  if (raw.startsWith('[') || raw.startsWith('{')) {
    const parsed = JSON.parse(raw);
    items = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.lines) ? parsed.lines : []);
  } else {
    items = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map((text, idx) => ({
      id: `L${String(idx + 1).padStart(3, '0')}`,
      text,
    }));
  }

  fs.mkdirSync(outDir, { recursive: true });
  const cachePath = path.join(outDir, '.elevenlabs-cache.json');
  let cache = {};
  if (!args['no-cache'] && fs.existsSync(cachePath)) {
    try { cache = JSON.parse(fs.readFileSync(cachePath, 'utf8')) || {}; } catch { cache = {}; }
  }

  const defaultVoice = args['voice-id'] || DEFAULT_VOICE_ID;
  const defaultModel = args.model || DEFAULT_MODEL_ID;
  const defaultFormat = args.format || DEFAULT_OUTPUT_FORMAT;
  const defaultSettings = buildVoiceSettings(args);
  const ext = defaultFormat.startsWith('pcm') ? 'pcm' : defaultFormat.startsWith('ulaw') ? 'ulaw' : 'mp3';

  const manifest = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const id = String(item.id || `L${String(i + 1).padStart(3, '0')}`);
    const text = String(item.text || '').trim();
    if (!text) continue;
    const voiceId = String(item.voice_id || item.voiceId || defaultVoice);
    const modelId = String(item.model_id || item.modelId || defaultModel);
    const outputFormat = String(item.output_format || item.outputFormat || defaultFormat);
    const voiceSettings = item.voice_settings || defaultSettings;
    const outFile = path.join(outDir, `${id}.${ext}`);
    const hash = crypto.createHash('sha256')
      .update(JSON.stringify({ text, voiceId, modelId, outputFormat, voiceSettings }))
      .digest('hex')
      .slice(0, 16);

    if (!args['no-cache'] && cache[id] === hash && fs.existsSync(outFile) && fs.statSync(outFile).size > 0) {
      manifest.push({ id, out: outFile, cached: true });
      continue;
    }

    const res = await synthesizeSpeech({
      text,
      voiceId,
      modelId,
      outputFormat,
      voiceSettings,
      languageCode: item.language_code || args.language,
      mode: item.mode || args.mode || null,
      accountId: item.account || args.account || null,
      refreshStale: i === 0 && !args['no-refresh'],
    });
    fs.writeFileSync(outFile, res.buffer);
    cache[id] = hash;
    fs.writeFileSync(cachePath, `${JSON.stringify(cache, null, 2)}\n`, 'utf8');
    manifest.push({
      id,
      out: outFile,
      cached: false,
      mode: res.mode,
      bytes: res.buffer.length,
      characterCost: res.characterCost,
      account: res.account,
    });
  }

  console.log(JSON.stringify({ ok: true, count: manifest.length, items: manifest }, null, 2));
}

async function cmdSfx(args) {
  const text = String(args.text || '').trim();
  const outPath = String(args.out || '').trim();
  if (!text) throw new Error('请通过 --text 提供音效描述');
  if (!outPath) throw new Error('请通过 --out 指定输出文件路径');

  const res = await generateSoundEffect({
    text,
    durationSeconds: args.duration !== undefined ? Number(args.duration) : undefined,
    promptInfluence: args.influence !== undefined ? Number(args.influence) : undefined,
    mode: args.mode || null,
    accountId: args.account || null,
    refreshStale: !args['no-refresh'],
  });
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, res.buffer);
  console.log(JSON.stringify({
    ok: true,
    mode: res.mode,
    out: path.resolve(outPath),
    bytes: res.buffer.length,
    characterCost: res.characterCost,
    account: res.account,
  }, null, 2));
}

async function cmdMcpTools(args) {
  const res = await listMcpTools({
    accountId: args.account || null,
    includeAgents: Boolean(args['include-agents'] || args.all),
    refreshStale: !args['no-refresh'],
  });
  console.log(JSON.stringify(res, null, 2));
}

async function cmdMcpCall(args) {
  const toolName = String(args.tool || args._[1] || '').trim();
  if (!toolName) throw new Error('请通过 --tool 指定 MCP 工具名');
  let toolArgs = {};
  if (typeof args.args === 'string') toolArgs = JSON.parse(args.args);
  else if (typeof args['args-file'] === 'string') toolArgs = JSON.parse(fs.readFileSync(args['args-file'], 'utf8'));
  const chars = args.chars !== undefined ? Number(args.chars) : 0;
  const res = await callMcpTool({
    name: toolName,
    arguments: toolArgs,
    requiredChars: chars,
    deductChars: chars > 0,
    accountId: args.account || null,
    refreshStale: !args['no-refresh'],
  });
  console.log(JSON.stringify(res, null, 2));
}

async function cmdMcpServe() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const write = msg => process.stdout.write(`${JSON.stringify(msg)}\n`);
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let msg;
    try { msg = JSON.parse(trimmed); }
    catch { continue; }
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') continue;
    if (msg.id === undefined || msg.id === null) continue;
    try {
      if (msg.method === 'initialize') {
        write({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: 'fox-elevenlabs-pool', version: '1.0.0' },
          },
        });
      } else if (msg.method === 'ping') {
        write({ jsonrpc: '2.0', id: msg.id, result: {} });
      } else if (msg.method === 'tools/list') {
        const listed = await listMcpTools();
        write({ jsonrpc: '2.0', id: msg.id, result: { tools: listed.tools } });
      } else if (msg.method === 'tools/call') {
        const called = await callMcpTool({
          name: msg.params?.name,
          arguments: msg.params?.arguments || {},
        });
        write({ jsonrpc: '2.0', id: msg.id, result: called.result });
      } else {
        write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } });
      }
    } catch (error) {
      write({
        jsonrpc: '2.0',
        id: msg.id,
        result: { isError: true, content: [{ type: 'text', text: error?.message || String(error) }] },
      });
    }
  }
}

async function cmdRequest(args) {
  const apiPath = String(args.path || '').trim();
  if (!apiPath) throw new Error('请通过 --path 指定 ElevenLabs API 路径（例如 /v1/voices）');
  const method = String(args.method || 'GET').toUpperCase();
  const outPath = typeof args.out === 'string' ? args.out.trim() : '';
  let body;
  if (typeof args.body === 'string') {
    body = JSON.parse(args.body);
  } else if (typeof args['body-file'] === 'string') {
    body = JSON.parse(fs.readFileSync(args['body-file'], 'utf8'));
  }

  const { result, account } = await performElevenLabsRequest({
    method,
    apiPath,
    body,
    responseType: outPath ? 'buffer' : 'json',
    requiredChars: args.chars !== undefined ? Number(args.chars) : 0,
    deductChars: Boolean(args.chars && Number(args.chars) > 0),
    accountId: args.account || null,
    refreshStale: !args['no-refresh'],
  });

  if (outPath) {
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, result.buffer);
    console.log(JSON.stringify({ ok: true, out: path.resolve(outPath), bytes: result.buffer.length, account: { id: account.id, label: account.label } }, null, 2));
  } else {
    console.log(JSON.stringify({ ok: true, account: { id: account.id, label: account.label }, data: result.data }, null, 2));
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0] || 'help';
  if (cmd === 'help' || args.help) {
    printHelp();
    return;
  }
  if (cmd === 'status') return cmdStatus(args);
  if (cmd === 'voices') {
    const res = await listVoices({ mode: args.mode || null, accountId: args.account || null });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (cmd === 'models') {
    const res = await listModels({ accountId: args.account || null });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (cmd === 'tts') return cmdTts(args);
  if (cmd === 'batch') return cmdBatch(args);
  if (cmd === 'sfx') return cmdSfx(args);
  if (cmd === 'mcp-tools') return cmdMcpTools(args);
  if (cmd === 'mcp-call') return cmdMcpCall(args);
  if (cmd === 'mcp-serve') return cmdMcpServe();
  if (cmd === 'request') return cmdRequest(args);
  throw new Error(`未知子命令：${cmd}（运行 --help 查看用法）`);
}

main()
  .catch(error => {
    console.error(error?.message || String(error));
    process.exitCode = 1;
  })
  .finally(() => {
    closeDefaultProxyPool();
  });
