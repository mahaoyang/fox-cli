import { readdir } from 'node:fs/promises';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Only top-level test files are executable tests; fixtures live in subdirectories.
const directory = fileURLToPath(new URL('../test/', import.meta.url));
const tests = (await readdir(directory, { withFileTypes: true }))
  .filter(entry => entry.isFile() && /\.(?:mjs|cjs)$/.test(entry.name))
  .map(entry => entry.name)
  .sort();

const browser = process.argv.includes('--browser');
// Keep tests with global mocks, subprocesses or lifecycle checks isolated.
const groups = [
  ['flow-cites', 'flow-data', 'flow-instruction-modes', 'flow-instruction-token'],
  ['fox-live-instruction', 'fox-live-prompt', 'fox-live-delivery'],
  ['prompt-clipboard', 'prompt-history', 'text-history', 'slash-commands'],
  ['attachment-view', 'markdown-compat', 'transcript-window', 'token-ticker'],
  ['proxy-config', 'proxy-diagnostics'],
  ['transfer-settings', 'transfer-context'],
  ['output-progress', 'background-tasks'],
].map(group => group.map(name => name + '.mjs'));
const grouped = new Set(groups.flat());
const smoke = process.argv.includes('--smoke');
const suite = smoke ? [
  ['model-pricing.mjs'],
  ['claude-catalog.mjs'],
  ['desktop-runtime.cjs'],
  ['startup-isolation.mjs'],
  ['session-runner.mjs'],
] : browser ? [
  ['optional-components', 'conversation-chrome'],
  ['transcript-performance', 'history-loading', 'session-history'],
  ['session-operations', 'first-message', 'history-prefetch'],
  ['concurrent-sessions', 'context-usage'],
  ['send-motion', 'steer-motion'],
  ['navigation-races', 'sorting', 'queue-edit-recovery'],
  ['channel-assets', 'app-update', 'prompt-editor-history'],
  ['prompt-files', 'background-tasks', 'local-paths', 'flow-panel'],
].map(group => group.map(name => 'browser/' + name + '.mjs'))
  : [...tests.filter(name => !grouped.has(name)).map(name => [name]), ...groups];


// Run ungrouped browser tests too. Only support modules are exempt from discovery.
if (browser && !smoke) {
  const included = new Set(suite.flat());
  const helpers = new Set(['fixture-files.mjs', 'fox-fixture.mjs', 'wait-for-async.mjs']);
  for (const file of (await readdir(path.join(directory, 'browser'))).sort()) {
    const name = 'browser/' + file;
    if (file.endsWith('.mjs') && !helpers.has(file) && !included.has(name)) suite.push([name]);
  }
}

if (!suite.length) throw new Error('No test files found');
const limit = Number(process.env.FOX_TEST_JOBS ?? (browser ? 2 : 4));
if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('FOX_TEST_JOBS must be a positive integer');
const started = performance.now();
const results = [];
// Start long integration cases early so they overlap with short checks.
const slow = new Set(['session-transfer.mjs', 'server-queue.mjs', 'simulation.mjs', 'integration.mjs']);
const pending = suite.sort((a, b) => Number(slow.has(b[0])) - Number(slow.has(a[0]))).values();
async function worker() {
  for (const files of pending) {
    if (process.exitCode) return;
    const start = performance.now();
    const test = files.join(', ');
    const args = files.length === 1 ? [path.join(directory, test)]
      : [fileURLToPath(new URL('./run-test-group.mjs', import.meta.url)), ...files];
    const child = spawn(process.execPath, args, {
      stdio: 'inherit',
      env: { ...process.env, FOX_DESKTOP: '0', FOX_HOME_MODE: process.env.FOX_HOME_MODE || 'isolated' },
    });
    const [code, signal] = await once(child, 'close');
    const seconds = (performance.now() - start) / 1000;
    results.push({ test, seconds });
    if (code !== 0) {
      console.error(`FAIL ${test} (${signal || code})`);
      process.exitCode = code || 1;
    }
  }
}
await Promise.all(Array.from({ length: Math.min(limit, suite.length) }, worker));
console.log(`${results.length}/${suite.length} groups finished in ${((performance.now() - started) / 1000).toFixed(1)}s`);
console.log('Total group time:', results.reduce((sum, r) => sum + r.seconds, 0).toFixed(1) + 's');
console.log('Slowest:', results.sort((a, b) => b.seconds - a.seconds).slice(0, 5)
  .map(({ test, seconds }) => `${test} ${seconds.toFixed(1)}s`).join(', '));
