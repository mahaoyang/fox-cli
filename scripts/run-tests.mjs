import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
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
for (const test of suite) {
  console.log(`\n> ${test}`);
  const result = spawnSync(process.execPath, [path.join(directory, test)], { stdio: 'inherit', env: { ...process.env, FOX_DESKTOP: '0', FOX_HOME_MODE: process.env.FOX_HOME_MODE || 'isolated' } });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
