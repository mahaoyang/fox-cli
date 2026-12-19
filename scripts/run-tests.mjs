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
const suite = browser ? [
  'browser/optional-components.mjs',
  'browser/app-update.mjs',
  'browser/first-message.mjs',
  'browser/concurrent-sessions.mjs',
  'browser/navigation-races.mjs',
  'browser/session-operations.mjs',
  'browser/background-tasks.mjs',
  'browser/context-usage.mjs',
  'browser/sorting.mjs',
  'browser/channel-assets.mjs',
  'browser/local-paths.mjs',
  'browser/flow-panel.mjs',
  'browser/prompt-files.mjs',
  'browser/prompt-editor-history.mjs',
] : tests;
if (!browser) console.log('SKIP: browser suite (run npm run test:browser)');

if (!suite.length) throw new Error('No test files found');
const limit = Number(process.env.FOX_TEST_JOBS ?? (browser ? 2 : 4));
if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('FOX_TEST_JOBS must be a positive integer');
const started = performance.now();
const results = [];
// Start long integration cases early so they overlap with short checks.
const slow = new Set(['session-transfer.mjs', 'server-queue.mjs', 'simulation.mjs', 'integration.mjs']);
const pending = suite.sort((a, b) => Number(slow.has(b)) - Number(slow.has(a))).values();
async function worker() {
  for (const test of pending) {
    if (process.exitCode) return;
    const start = performance.now();
    const child = spawn(process.execPath, [path.join(directory, test)], {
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
console.log(`${results.length}/${suite.length} finished in ${((performance.now() - started) / 1000).toFixed(1)}s`);
console.log('Total file time:', results.reduce((sum, r) => sum + r.seconds, 0).toFixed(1) + 's');
console.log('Slowest:', results.sort((a, b) => b.seconds - a.seconds).slice(0, 5)
  .map(({ test, seconds }) => `${test} ${seconds.toFixed(1)}s`).join(', '));
