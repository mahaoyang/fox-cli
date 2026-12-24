// Sending must not make the page jump: the composer closes smoothly and a queued message is always on screen exactly once.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const data = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-motion-'));
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: data, FOX_DESKTOP: '0', FOX_HOME_MODE: 'isolated', PORT: '0', HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'inherit'] });
let browser;
try {
  const [ready] = await once(server.stdout, 'data');
  const base = 'http://127.0.0.1:' + String(ready).match(/FOX_READY:(\d+)/)[1];
  const post = async (url, body) => {
    const response = await fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.ok(response.ok);
    return response.json();
  };
  const { instance } = await post('/api/instances', { name: 'Motion', simulation: true });
  await post(`/api/instances/${instance.id}/sessions`, {});
  browser = await chromium.launch({ headless: true, executablePath: process.env.FOX_CHROMIUM_PATH, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } }), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base);
  await page.waitForFunction(() => document.querySelector('#current-model').textContent !== '—');
  const input = page.locator('#prompt-input');
  // One sample per painted frame, taken after every other frame callback.
  const send = async (text, mark) => {
    await input.click();
    await page.keyboard.insertText(text);
    await page.evaluate(mark => {
      const frames = window.frames_ = [], stop = performance.now() + 1500;
      const sample = () => {
        const count = selector => [...document.querySelectorAll(selector)].filter(node => node.getClientRects().length).map(node => node.textContent.split(mark).length - 1).reduce((a, b) => a + b, 0);
        frames.push({ top: document.querySelector('.composer').getBoundingClientRect().top, queue: count('#prompt-queue .queue-text'), sent: count('#messages .message.user') });
      };
      const channel = new MessageChannel();
      channel.port1.onmessage = sample;
      const tick = () => { channel.port2.postMessage(0); if (performance.now() < stop) requestAnimationFrame(tick); };
      sample();
      tick();
    }, mark);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1600);
    return page.evaluate(() => window.frames_);
  };
  await send('first message', 'first');
  await page.waitForFunction(() => document.querySelector('.cancel-reply').classList.contains('hidden'));
  const tall = await send(`tall ${'long line '.repeat(45)}`, 'tall');
  const tops = tall.map(frame => frame.top), total = tops.at(-1) - tops[0];
  const steps = tops.slice(1).map((top, index) => top - tops[index]);
  assert.ok(total > 40, `the composer closes after a tall message: ${total}`);
  assert.ok(steps.every(step => step > -0.5), 'the composer closes in one direction');
  assert.ok(new Set(tops.map(Math.round)).size > 4, `the composer closes over several frames: ${[...new Set(tops)]}`);
  // Sent while a reply is running, or right after one: the row may queue first, then becomes a message.
  for (const mark of ['alpha', 'beta', 'gamma']) {
    const frames = await send(`${mark} message`, mark);
    const from = frames.findIndex(frame => frame.queue + frame.sent > 0);
    assert.ok(from >= 0, `${mark} appears`);
    const wrong = frames.slice(from).filter(frame => frame.queue + frame.sent !== 1);
    assert.deepEqual(wrong, [], `${mark} is on screen exactly once in every frame`);
  }
  assert.deepEqual(errors, []);
  console.log('PASS browser: the composer closes smoothly and queued messages hand over without a gap or duplicate');
} finally {
  await browser?.close();
  const exited = once(server, 'exit'); server.kill(); await exited;
  await fs.rm(data, { recursive: true, force: true });
}
