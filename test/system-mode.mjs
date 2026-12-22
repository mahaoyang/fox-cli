import { uniqueProfileName } from '../shared/policies/names.js';
import { ensureWorkspace } from '../server/infrastructure/files/paths.mjs';
import { resolveSystemBinary } from '../server/infrastructure/processes/installed-binary.mjs';
import { agentEnv } from '../server/infrastructure/processes/agent-env.mjs';
import { claudeEnv, claudeTerminalUnset, resolveClaude } from '../server/infrastructure/providers/claude-runtime.mjs';
import { antigravityEnv, resolveAntigravity } from '../server/infrastructure/providers/antigravity.mjs';
import { listAttachments } from '../server/infrastructure/files/attachment-library.mjs';
import { parseProxy } from '../server/infrastructure/network/proxy.mjs';
import { exportProfile, validateProfileBundleHeader, validateProfileEntry, restoreProfile } from '../server/infrastructure/files/profile-transfer.mjs';
import { ccrOrigin, saveDeepseekCredentials } from '../server/infrastructure/providers/deepseek-credentials.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { systemAgentEnv } from '../server/infrastructure/processes/agent-env.mjs';
import { claudeSystemEnv } from '../server/infrastructure/providers/claude-runtime.mjs';
import { createAccountRegistrationActions } from '../server/application/profiles/registration-actions.mjs';
import { createAccountProfileActions } from '../server/application/profiles/edit-actions.mjs';
import { createRuntimeActions } from '../server/application/system/runtime-actions.mjs';

// 1. systemAgentEnv preserves host env without injecting isolated dirs
{
  const base = { HOME: '/real/home', CODEX_HOME: '/real/.codex', KIRO_HOME: '/real/.kiro', CUSTOM: '1' };
  const env = systemAgentEnv(base);
  assert.deepEqual(env, base);
  assert.notEqual(env, base);
}

// 2. claudeSystemEnv strips CLAUDECODE while preserving host auth/config vars
{
  const base = { HOME: '/real/home', CLAUDE_CONFIG_DIR: '/real/.claude', ANTHROPIC_API_KEY: 'sk-host', CLAUDECODE: '1' };
  const env = claudeSystemEnv(base);
  assert.equal(env.HOME, '/real/home');
  assert.equal(env.CLAUDE_CONFIG_DIR, '/real/.claude');
  assert.equal(env.ANTHROPIC_API_KEY, 'sk-host');
  assert.equal(env.CLAUDECODE, undefined);
  assert.equal(env.DISABLE_AUTOUPDATER, '1');
  assert.equal(env.DISABLE_TELEMETRY, '1');
  assert.equal(claudeEnv('/isolated', { DISABLE_TELEMETRY: '0' }).DISABLE_TELEMETRY, '1');
  assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1');
}

// 3. Account registration + profile update + cli-command for systemMode
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-system-mode-'));
try {
  const sharedWorkspace = path.join(tmp, 'workspace');
  const instances = new Map();
  const instanceHome = id => path.join(tmp, 'profiles', id);
  const ensureProfile = id => { fs.mkdirSync(instanceHome(id), { recursive: true }); return { CODEX_HOME: path.join(instanceHome(id), '.codex') }; };
  const profileState = { put: item => instances.set(item.id, item), remove: id => instances.delete(id) };
  const appSettings = { tools: { claude: {}, codex: {}, antigravity: {}, kiro: {}, deepseek: {}, ccr: {} } };
  const register = createAccountRegistrationActions({ ensureWorkspace,
    ccrOrigin, saveDeepseekCredentials, exportProfile, validateProfileBundleHeader, validateProfileEntry, restoreProfile, parseProxy,
    profileState, sharedWorkspace, instances, loginProcesses: new Map(), importingProfiles: new Set(),
    instanceHome, ensureProfile, save: () => {},
    appSettings, importProfile: async () => ({}), sanitize: item => item,
  });

  // Valid systemMode creation for claude
  const created = await register({ operation: 'create-profile', input: { provider: 'claude', name: 'Host Claude', systemMode: true } });
  assert.equal(created.status, 201);
  assert.equal(created.value.instance.systemMode, true);
  assert.equal(created.value.instance.simulation, false);

  assert.equal(created.value.instance.name, 'Host Claude');

  for (const [systemMode, name] of [
    [false, 'CC'],
    [false, 'CC1'],
    [true, 'CCL'],
    [true, 'CCL1'],
    [false, 'CC2'],
  ]) {
    const result = await register({ operation: 'create-profile', input: { provider: 'claude', systemMode } });
    assert.equal(result.value.instance.name, name);
  }

  // Every CLI is its own namespace; clashes inside one take a bare number.
  const own = [{ id: 'a', provider: 'claude', name: 'Work' }, { id: 'b', provider: 'claude', name: 'Team 7' }];
  assert.equal(uniqueProfileName('Work', 'codex', own), 'Work');
  assert.equal(uniqueProfileName('work', 'claude', own), 'work1');
  assert.equal(uniqueProfileName('Team 7', 'claude', own), 'Team 7 1');
  assert.equal(uniqueProfileName('Work', 'claude', own, 'a'), 'Work');

  // Rejects systemMode for API providers, simulation combo, and importPath
  await assert.rejects(() => register({ operation: 'create-profile', input: { provider: 'deepseek', systemMode: true } }), /不支持本机系统模式/);
  await assert.rejects(() => register({ operation: 'create-profile', input: { provider: 'codex', systemMode: true, simulation: true } }), /不能同时开启/);
  await assert.rejects(() => register({ operation: 'create-profile', input: { provider: 'kiro', systemMode: true, importPath: '/tmp' } }), /无需导入目录/);

  // Update rejects importPath on systemMode profile
  const profileActions = createAccountProfileActions({
    listAttachments, ccrOrigin, saveDeepseekCredentials, parseProxy,
    profileState, conversationState: { forget: () => {} }, DATA: tmp, managedWorkspace: () => false,
    forgetProxyDiagnostics: () => {}, runner: { forget: () => {} }, queueService: { forget: () => {} },
    instances, closeStreams: () => {}, loginProcesses: new Map(), proxyProcesses: new Map(), importingProfiles: new Set(),
    instanceHome, save: () => {}, lifecycle: { exclusive: async (_id, fn) => fn(), forgetProfile: () => {} },
    runtimeResources: { forget: () => {} }, importProfile: async () => ({}), conversations: new Map(),
    saveConversations: async () => {}, sanitize: item => item, kiroModelRefreshes: new Map(), kiroModels: new Map(),
    hasActivePrompt: () => false, markDisconnected: () => {}, publish: () => {}, stopAcpAndWait: async () => {},
    starts: new Map(), codexLogin: { cancel: async () => {} }, checkProxyConfig: async () => {},
    initializations: new Map(), diagnostics: new Map(), proxyDefaults: new Map(),
  });
  const badUpdate = await profileActions({ operation: 'update', id: created.value.instance.id, item: created.value.instance, input: { importPath: '/tmp' } });
  assert.equal(badUpdate.status, 400);
  assert.match(badUpdate.value.error, /无需导入目录/);

  // cli-command for systemMode returns no isolated dir overrides and empty unsetEnv
  const runtimeActions = createRuntimeActions({
    antigravityEnv, resolveAntigravity, claudeEnv, claudeTerminalUnset, resolveClaude, agentEnv, resolveSystemBinary,
    instances, instanceHome, ensureProfile,
    runtimes: { status: () => [], resolve: async (_name, fallback) => fallback || '/usr/bin/claude' },
    prepareKiro: async () => { throw new Error('should not call prepareKiro in systemMode'); },
    applyProxy: async () => {},
  });
  const cli = await runtimeActions({ operation: 'cli-command', input: { id: created.value.instance.id } });
  assert.equal(cli.status, 200);
  assert.deepEqual(cli.value.env, { DISABLE_TELEMETRY: '1' });
  assert.deepEqual(cli.value.unsetEnv, []);

  // Kiro systemMode cli-command does not call prepareKiro
  const kiroCreated = await register({ operation: 'create-profile', input: { provider: 'kiro', name: 'Host Kiro', systemMode: true } });
  const kiroCli = await runtimeActions({ operation: 'cli-command', input: { id: kiroCreated.value.instance.id } });
  assert.equal(kiroCli.status, 200);
  assert.deepEqual(kiroCli.value.env, {});
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('system-mode ok');
