import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createFeaturizeComponent } from '../server/infrastructure/components/featurize.mjs';

const home = await mkdtemp(path.join(os.tmpdir(), 'fox-featurize-'));
const cli = path.join(home, '.agents', 'skills', 'featurize', 'scripts', 'fz.py');
let calls = 0;
let fail = false;
const result = {
  user: { name: 'GPU user', balance: 0, plain_api_token: 'fixture-secret' },
  instances: [{ short_id: 'gpu-1', gpu_count: 1, ssh: { password: 'fixture-secret' } }],
  queues: [{ id: 'queue-1' }],
  catalog: [{ type: 'A4000', available_units: 0, price_per_hour: 0.94 }],
};
const component = createFeaturizeComponent({
  ROOT: path.resolve(import.meta.dirname, '..'), home,
  async run(command, args, options) {
    calls++;
    assert.equal(command, 'python3');
    assert.deepEqual(args, [cli, 'context', '--json']);
    assert.equal(options.env.HOME, home);
    if (fail) throw new Error('fixture-secret');
    return { stdout: JSON.stringify(result) };
  },
});

try {
  assert.equal(component.describe().exists, false);
  assert.deepEqual(await component.settings.read(), { status: 'uninstalled' });
  await mkdir(path.dirname(cli), { recursive: true });
  await writeFile(cli, '');
  assert.equal(component.describe().exists, true);
  assert.equal(calls, 0);
  const first = component.settings.read();
  assert.equal(component.settings.read(), first);
  const status = await first;
  assert.equal(status.name, 'GPU user');
  assert.equal(status.balance, 0);
  assert.equal(status.instances[0].id, 'gpu-1');
  assert.equal(status.instances[0].units, 1);
  assert.equal(status.queueCount, 1);
  assert.deepEqual(status.catalog, [{ type: 'A4000', available: 0, price: 0.94 }]);
  assert.doesNotMatch(JSON.stringify(status), /fixture-secret|password|token/);
  fail = true;
  await assert.rejects(component.settings.read(), /^Error: 无法读取 Featurize 状态/);
  fail = false;
  assert.deepEqual(await component.settings.read(), status);
  assert.equal(calls, 3);
  console.log('PASS: Featurize queries only on demand, coalesces refreshes and filters credentials');
} finally {
  await rm(home, { recursive: true, force: true });
}
