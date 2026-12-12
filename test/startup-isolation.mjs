import assert from 'node:assert/strict';
import { createStartup } from '../public/features/session/startup.js';
const tick = () => new Promise(resolve => setImmediate(resolve));
for (const failure of ['pending', 'rejected']) {
  const kiro = { id: 'kiro', provider: 'kiro', status: 'stopped' };
  const codex = { id: 'codex', provider: 'codex', status: 'stopped' };
  const state = { instances: [], selected: null };
  const calls = [], errors = [];
  let finish, warmed;
  const warmup = new Promise(resolve => { warmed = resolve; });
  const waiting = new Promise(resolve => { finish = resolve; });
  const warmupFailures = [];
  let renders = 0, workspaceReady = 0, historyReady;
  const startup = createStartup({
    state, selected: () => state.instances.find(item => item.id === state.selected),
    notifyError: error => errors.push(error.message),
    reportWarmupFailure: id => warmupFailures.push(id),
    request: async path => {
      calls.push(path);
      if (path === '/api/state') return { instances: [kiro, { id: 'broken', provider: 'codex' }, codex] };
      if (path.includes('/broken/')) throw new Error('CLI unavailable');
      return { init: {} };
    },
    loadSession: async (_id, { onHistoryReady }) => { historyReady = onHistoryReady; if (failure === 'rejected') throw new Error('history unavailable'); await waiting; },
    conversationScope: { capture: () => () => true },
    activityFor: () => ({}), resources: {hydrate() {}}, restoreActiveTab: () => null,
    render: () => { renders++; }, renderList() {}, renderAccount: warmed,
    syncFocusEvents() {}, rememberActiveTab() {}, acceptInit() {},
  });
  let timeout;
  try {
    await Promise.race([
      startup.refresh({ onHistoryReady: () => { workspaceReady++; } }),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('Account refresh blocked on Kiro/history')), 1000); }),
    ]);
  } finally { clearTimeout(timeout); }
  assert.equal(renders, 1);
  if (failure === 'pending') {
    assert.equal(workspaceReady, 0, 'startup update stays behind first history');
    historyReady();
    assert.equal(workspaceReady, 1, 'startup update need not wait for CLI connection');
  }
  assert.equal(state.instances.length, 3);
  await warmup;
  assert.ok(calls.includes('/api/instances/codex/start'), 'Codex must start despite Kiro failure or pending download');
  assert.equal(codex.status, 'running');
  assert.deepEqual(warmupFailures, ['broken']);
  assert.ok(!calls.includes('ensureConnected'), 'Selected Kiro must not connect during startup warmup');
  assert.ok(!calls.includes('/api/instances/kiro/start'), 'Kiro must not start in the background');
  if (failure === 'rejected') assert.deepEqual(errors, ['history unavailable']);
  finish(false); await tick();
  assert.equal(workspaceReady, 1, 'first history completion or failure signals readiness once');
}
console.log('PASS: account list survives history errors; pending/rejected Kiro cannot block Codex startup');
