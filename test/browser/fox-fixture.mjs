import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

export async function startFox(env = {}) {
  const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
  const dir = await mkdtemp(path.join(tmpdir(), 'fox-ui-'));
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, ...env, FOX_DATA_DIR: dir, FOX_DESKTOP: '0', FOX_HOME_MODE: 'isolated', PORT: '0', HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const exited = once(server, 'exit');
  let browser;
  async function close() {
    try {
      await browser?.close();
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
    browser = await chromium.launch({ executablePath: process.env.FOX_CHROMIUM_PATH, headless: true, args: ['--no-sandbox'] });
    return { browser, base, api, close };
  } catch (error) {
    await close();
    throw error;
  }
}
