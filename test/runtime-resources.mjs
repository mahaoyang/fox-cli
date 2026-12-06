import assert from 'node:assert/strict';
import { createRuntimeResources } from '../server/infrastructure/processes/resources.mjs';
let time = 0, listening = false, working = false, calls = 0, release;
const processes = new Map([['p', {}]]);
const resources = createRuntimeResources({ processMaps: [processes], subscribed: () => listening, busy: () => working, releaseProfile: async () => { calls++; if (release) await release; }, log: () => assert.fail('unexpected reclamation error'), idleMs: 100, graceMs: 30, now: () => time, intervalMs: 100000 });
try {
  await resources.tick(); time = 29; await resources.tick(); assert.equal(calls, 0);
  working = true; time = 30; await resources.tick();
  working = false; time = 129; await resources.tick(); assert.equal(calls, 0, 'tasks extend leases');
  listening = true; time = 130; await resources.tick(); assert.equal(calls, 0, 'subscribers keep runtime');
  listening = false; resources.detached('p'); time = 160;
  let settle; release = new Promise(resolve => { settle = resolve; });
  const first = resources.tick(); await resources.tick(); assert.equal(calls, 1, 'deduplicate overlapping reclamations');
  settle(); await first;
  resources.attached('p'); resources.release('p'); time = 259; await resources.tick(); assert.equal(calls, 1);
  resources.forget('p'); processes.delete('p'); await resources.tick();
} finally { resources.dispose(); }
console.log('PASS: subscription leases, task keepalive, idle/grace policy, reclamation deduplication and disposal');

{
  let now = 0, reclaimed = 0;
  const manager = createRuntimeResources({
    processMaps: [new Map([['p', {}]])], subscribed: () => false, busy: () => false,
    releaseProfile: async () => { reclaimed++; }, log: assert.fail, now: () => now,
    idleMs: 100, intervalMs: 100000,
  });
  try {
    const releaseTurn = manager.acquire('p');
    const releaseLifecycle = manager.acquire('p');
    now = 1000;
    await manager.tick();
    releaseTurn();
    releaseTurn();
    now = 2000;
    await manager.tick();
    assert.equal(reclaimed, 0);
    releaseLifecycle();
    now = 2099;
    await manager.tick();
    assert.equal(reclaimed, 0);
    now = 2100;
    await manager.tick();
    assert.equal(reclaimed, 1);
  } finally { manager.dispose(); }
}
