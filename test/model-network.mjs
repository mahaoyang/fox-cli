import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { createCodexAdapter } from '../server/infrastructure/providers/codex.mjs';

const child = new EventEmitter();
child.stdin = new PassThrough(); child.stdout = new PassThrough();
let attempts = 0, releaseModels, releaseConfig;
const notifications = [];
createInterface({ input: child.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (!message.id) return;
  const reply = result => child.stdout.write(JSON.stringify({ id: message.id, result }) + '\n');
  if (message.method === 'model/list') {
    attempts++;
    if (attempts === 1) child.stdout.write(JSON.stringify({ id: message.id, error: { message: 'network unavailable' } }) + '\n');
    else releaseModels = () => reply({ data: [{ model: 'available', isDefault: true }], nextCursor: null });
  } else if (message.method === 'config/read') releaseConfig = () => reply({ config: {} });
  else reply({});
});
const adapter = createCodexAdapter(child, { emit() {}, permission() {}, notification: (...args) => notifications.push(args) });
await adapter.call('initialize');
await new Promise(resolve => setImmediate(resolve));
assert.equal(attempts, 1);
assert.equal((await adapter.call('fox/modelOptions', { cached: true })).configOptions[0].options.length, 0);
assert.equal(attempts, 2, 'opening the picker retries failed discovery');
await adapter.call('fox/modelOptions', { cached: true });
assert.equal(attempts, 2, 'concurrent reads reuse discovery');
releaseModels();
await new Promise(resolve => setImmediate(resolve));
assert.equal(notifications[0][1].configOptions[0].options[0].value, 'available', 'slow config/read does not delay the catalog');
assert.equal((await adapter.call('fox/modelOptions', { cached: true })).configOptions[0].options[0].value, 'available');
releaseConfig();
child.emit('exit', 0);
console.log('PASS: model snapshots never await discovery, failed discovery retries, concurrent requests deduplicate, slow configuration does not block models');
