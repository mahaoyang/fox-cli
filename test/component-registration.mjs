import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { registerComponents } from '../server/bootstrap/components.mjs';

const DATA = await mkdtemp(path.join(tmpdir(), 'fox-register-'));
const disabled = process.env.FOX_DISABLED_COMPONENTS;
const log = console.error;
const errors = [];
try {
  process.env.FOX_DISABLED_COMPONENTS = 'channel-bridge, off';
  console.error = (...args) => errors.push(args.join(' '));
  let calls = 0, skipped = true;
  const settings = { key: 'sample-config' };
  const route = () => {};
  const registry = await registerComponents({ DATA }, {
    off() { skipped = false; },
    broken() { throw new Error('startup failure'); },
    partial: () => ({
      id: 'partial', describe: () => null,
      extendEnvironment() { throw new Error('environment failure'); },
    }),
    sample() {
      calls++;
      return {
        id: 'sample', settings, route,
        describe: () => ({ id: 'sample' }),
        extendEnvironment(base) {
          base.https_proxy = 'mutated';
          return { EXAMPLE: 'ok', CODEX_HOME: 'other', HOME: 'other', https_proxy: 'other', NO_PROXY: '*' };
        },
      };
    },
  });
  assert.equal(skipped, true);
  assert.deepEqual(registry.availability, { 'channel-bridge': false, off: false, broken: false, partial: true, sample: true });
  assert.deepEqual(registry.componentRoutes, [route]);
  assert.equal(registry.toolSettings.get(settings.key), settings);
  assert.deepEqual(registry.toolsService.list(['sample']).map(tool => tool.id), ['sample']);
  const base = { https_proxy: 'host' };
  assert.deepEqual(registry.systemAgentEnv(base), { https_proxy: 'host', EXAMPLE: 'ok' });
  assert.equal(base.https_proxy, 'host');
  assert.equal(registry.agentEnv(DATA, base).CODEX_HOME, path.join(DATA, '.codex'));
  assert.equal(calls, 1);
  assert.ok(errors.some(message => message.includes('broken')));
  assert.ok(errors.some(message => message.includes('partial')));
} finally {
  console.error = log;
  if (disabled === undefined) delete process.env.FOX_DISABLED_COMPONENTS;
  else process.env.FOX_DISABLED_COMPONENTS = disabled;
  await rm(DATA, { recursive: true, force: true });
}
console.log('PASS: one registration per tool, disabled and failed components isolated, host credentials and proxy policy preserved');
