import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
const { agentEnv, usesRealHome, realUserHome } = await import('../server/infrastructure/processes/agent-env.mjs');
const account = '/data/profiles/abc';
const real = realUserHome();
const unchanged = { ...process.env };
// run-tests.mjs forces isolated mode; this test checks both modes explicitly.
process.env.FOX_HOME_MODE = 'isolated';
let env = agentEnv(account, {});
assert.equal(env.HOME, account); assert.equal(env.USERPROFILE, account);
delete process.env.FOX_HOME_MODE;
env = agentEnv(account, { PATH: '/bin' });
assert.equal(env.PATH, '/bin');
assert.equal(env.KIRO_HOME, path.join(account, '.kiro'));
assert.equal(env.CODEX_HOME, path.join(account, '.codex'));
assert.equal(env.XDG_DATA_HOME, path.join(account, '.local', 'share'));
if (process.platform === 'linux') {
  assert.ok(usesRealHome());
  assert.equal(env.HOME, real, 'Linux keeps the real user home');
  assert.notEqual(env.HOME, account);
  // A nested session may itself run with a profile HOME; the passwd entry is still the real home.
  process.env.HOME = account; assert.equal(agentEnv(account, {}).HOME, os.userInfo().homedir); process.env.HOME = unchanged.HOME;
} else assert.equal(env.HOME, account);

const { createAgentEnvironment } = await import('../server/infrastructure/processes/agent-env.mjs');
const { compshareAgentEnv } = await import('../server/infrastructure/components/compshare-cli.mjs');
const { xiangongyunAgentEnv } = await import('../server/infrastructure/components/xiangongyun.mjs');
const { agentEnv: componentAgentEnv } = createAgentEnvironment([
  { extendEnvironment: compshareAgentEnv }, { extendEnvironment: xiangongyunAgentEnv },
]);
const componentEnv = componentAgentEnv(account, { PATH: '/bin' });
assert.equal(componentEnv.XDG_CONFIG_HOME, path.join(account, '.config'));
assert.ok(componentEnv.COMPSHARE_CONFIG_FILE && !componentEnv.COMPSHARE_CONFIG_FILE.startsWith(account), 'compshare config stays on real host path despite isolated XDG_CONFIG_HOME');
assert.ok(componentEnv.XIANGONGYUN_CONFIG_FILE && !componentEnv.XIANGONGYUN_CONFIG_FILE.startsWith(account), 'xiangongyun config stays on real host path despite isolated XDG_CONFIG_HOME');

console.log('PASS: account state isolated by KIRO_HOME/CODEX_HOME/XDG, HOME left as the real user home on Linux');
