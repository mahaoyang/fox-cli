// A message sent into a running Codex or Claude Code turn stays on screen, exactly once, until the CLI confirms it.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');

async function scenario(browser, steerMs) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-steer-'));
  const imported = path.join(root, 'import');
  await fs.mkdir(imported);
  await fs.writeFile(path.join(imported, 'auth.json'), '{}');
  await fs.writeFile(path.join(imported, 'config.toml'), 'model = "model-a"');
  const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: path.join(root, 'data'), FOX_DESKTOP: '0', FOX_HOME_MODE: 'isolated', PORT: '0', HOST: '127.0.0.1', FOX_FIXTURE_TURN_MS: '15000', FOX_FIXTURE_STEER_MS: String(steerMs) }, stdio: ['ignore', 'pipe', 'inherit'] });
  const context = await browser.newContext({ viewport: { width: 1100, height: 760 } });
  try {
    const [ready] = await once(server.stdout, 'data');
    const base = 'http://127.0.0.1:' + String(ready).match(/FOX_READY:(\d+)/)[1];
    const post = async (url, body = {}) => {
      const response = await fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      assert.ok(response.ok, await response.clone().text());
      return response.json();
    };
    const { instance } = await post('/api/instances', { provider: 'codex', name: 'Codex', codexPath: path.resolve('test/fixtures/codex.mjs'), importPath: imported });
    await post(`/api/instances/${instance.id}/start`);
    await post(`/api/instances/${instance.id}/sessions`);
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base);
    await page.waitForFunction(() => document.querySelector('#current-model').textContent !== '—');
    const input = page.locator('#prompt-input');
    const enter = async text => { await input.click(); await page.keyboard.insertText(text); await page.keyboard.press('Enter'); };
    const checkReturn = steerMs === 3600;
    await enter(checkReturn ? 'history line '.repeat(600) : 'start');
    await page.locator('#messages .message.assistant:not(.receiving-preview)').first().waitFor();
    const marks = ['alpha', 'beta', 'gamma'];
    await page.evaluate(marks => {
      window.frames_ = []; window.places_ = [];
      const rows = selector => [...document.querySelectorAll(selector)].filter(node => node.getClientRects().length).map(node => node.textContent).join('\n');
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        const queue = rows('#prompt-queue .queue-text'), sent = rows('#messages .message.user');
        const row = [...document.querySelectorAll('#prompt-queue .queue-text')].find(node => node.textContent.includes('alpha'));
        const message = [...document.querySelectorAll('#messages .message.user .message-bubble')].find(node => node.textContent.includes('alpha'));
        const node = row?.getClientRects().length ? row : message, style = node && getComputedStyle(node);
        places_.push(node && { queued: node === row, top: node.getBoundingClientRect().top, left: node.getBoundingClientRect().left, color: style.color, heading: !!document.querySelector('.queue-heading').getClientRects().length });
        frames_.push(marks.map(mark => [queue.split(mark).length - 1, sent.split(mark).length - 1]));
      };
      const tick = () => { channel.port2.postMessage(0); requestAnimationFrame(tick); };
      tick();
    }, marks);
    if (checkReturn) {
      await page.locator('.composer-input').evaluate(async input => {
        await Promise.allSettled(input.getAnimations().map(a => a.finished));
      });
      await page.locator('#messages').evaluate(box => {
        if (box.scrollHeight <= box.clientHeight + 80) throw new Error('History must extend beyond the viewport');
        box.scrollTop = 0;
      });
      await page.locator('#scroll-to-bottom.is-visible').waitFor({ timeout: 3000 });
    }
    await enter('alpha text');
    await enter('beta line one\n\nbeta-second line  ');
    await enter('gamma text');
    if (checkReturn) {
      await page.waitForFunction(() => {
        const box = document.querySelector('#messages');
        return box.scrollHeight - box.scrollTop - box.clientHeight <= 1;
      }, null, { timeout: 2000 });
      assert.ok(await page.locator('#prompt-queue .queue-row').count(), 'returns to the bottom before queued messages are confirmed');
    }
    await page.waitForFunction(() => document.querySelector('#messages').textContent.includes('gamma text') && !document.querySelector('#prompt-queue .queue-row')?.getClientRects().length, null, { timeout: steerMs * 3 + 8000 });
    await page.waitForTimeout(300);
    const frames = await page.evaluate(() => frames_);
    marks.forEach((mark, index) => {
      const seen = frames.map(frame => frame[index]), first = seen.findIndex(([queue, sent]) => queue + sent > 0);
      assert.ok(first >= 0, mark + ' was rendered');
      const expected = mark === 'beta' ? 2 : 1;
      const wrong = seen.slice(first).filter(([queue, sent]) => queue + sent !== expected);
      assert.deepEqual(wrong.slice(0, 3), [], `${mark} is on screen exactly once with a ${steerMs}ms confirmation (${wrong.length} of ${seen.length} frames differ)`);
    });
    if (!steerMs) {
      const places = (await page.evaluate(() => places_)).filter(Boolean);
      const at = places.findIndex(place => !place.queued), [before, after] = [places[at - 1], places[at]];
      assert.ok(at >= 0, 'the first prompt reached the transcript');
      assert.equal(places.some(place => place.heading), false, 'a message taken at once never flashes the queue heading');
      if (before) {
        assert.ok(Math.abs(before.top - after.top) <= 2 && Math.abs(before.left - after.left) <= 1, `the row becomes the message in place: ${JSON.stringify([before, after])}`);
        assert.equal(before.color, after.color);
      }
    }
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    const exited = once(server, 'exit'); server.kill(); await exited;
    await fs.rm(root, { recursive: true, force: true });
  }
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.FOX_CHROMIUM_PATH, args: ['--no-sandbox'] });
try {
  const results = await Promise.allSettled([0, 400, 3600].map(ms => scenario(browser, ms)));
  const failed = results.filter(result => result.status === 'rejected');
  for (const { reason } of failed) console.error(reason.message);
  assert.equal(failed.length, 0);
  console.log('PASS browser: steered messages stay visible until the CLI confirms them, without duplicates');
} finally { await browser.close(); }
