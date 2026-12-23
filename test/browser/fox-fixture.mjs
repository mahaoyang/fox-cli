import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

let sharedBrowser;
async function launch() {
  const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
  return chromium.launch({ executablePath: process.env.FOX_CHROMIUM_PATH, headless: true, args: ['--no-sandbox'] });
}

export async function withBrowser(run) {
  sharedBrowser = await launch();
  try {
    await run();
  } finally {
    await sharedBrowser.close();
    sharedBrowser = undefined;
  }
}

// browser.newPage creates a separate context, including cookies and storage.
export async function acquireBrowser() {
  const browser = sharedBrowser ?? await launch();
  async function releaseBrowser() {
    if (!sharedBrowser) return browser.close();
    await Promise.all(browser.contexts().map(context => context.close()));
  }
  return { browser, releaseBrowser };
}

export async function startFox(env = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'fox-ui-'));
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, ...env, FOX_DATA_DIR: dir, FOX_DESKTOP: '0', FOX_HOME_MODE: 'isolated', PORT: '0', HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const exited = once(server, 'exit');
  let lease;
  async function close() {
    try {
      await lease?.releaseBrowser();
    } finally {
      server.kill();
      await exited;
      await rm(dir, { recursive: true, force: true, maxRetries: 10 });
    }
  }
  try {
    const lines = createInterface({ input: server.stdout });
    let base;
    for await (const line of lines) {
      const port = line.match(/FOX_READY:(\d+)/)?.[1];
      if (port) {
        base = 'http://127.0.0.1:' + port;
        break;
      }
    }
    assert.ok(base, 'Fox exited before startup');
    server.stdout.resume();
    async function api(route, body, method = body ? 'POST' : 'GET') {
      const response = await fetch(base + '/api/' + route, {
        method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const value = await response.json();
      assert.ok(response.ok, JSON.stringify(value));
      return value;
    }
    lease = await acquireBrowser();
    return { browser: lease.browser, base, api, close, dir };
  } catch (error) {
    await close();
    throw error;
  }
}
