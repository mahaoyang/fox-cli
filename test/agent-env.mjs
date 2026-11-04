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
console.log('PASS: account state isolated by KIRO_HOME/CODEX_HOME/XDG, HOME left as the real user home on Linux');
