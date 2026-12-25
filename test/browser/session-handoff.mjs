import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const data = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-handoff-browser-'));
const child = spawn(process.execPath, ['server.mjs'], {
  env: { ...process.env, FOX_DATA_DIR: data, PORT: '0' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
let browser;
try {
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Fox server did not start')), 10000);
    child.stdout.on('data', chunk => {
      const port = /FOX_READY:(\d+)/.exec(String(chunk))?.[1];
      if (port) { clearTimeout(timer); resolve(port); }
    });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Fox server exited with ${code}`)); });
  });
  const base = `http://127.0.0.1:${port}`;
  async function post(url, data) {
    const response = await fetch(base + url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
    const result = await response.json();
    assert.ok(response.ok, JSON.stringify(result));
    return result;
  }
  const { instance: writer } = await post('/api/instances', { name: 'Writer', provider: 'kiro', simulation: true });
  const { instance: reviewer } = await post('/api/instances', { name: 'Reviewer', provider: 'codex', simulation: true });
  const { instance: peer } = await post('/api/instances', { name: 'Second Writer', provider: 'kiro', simulation: true });
  const { sessionId } = await post(`/api/instances/${writer.id}/sessions`, {});
  browser = await chromium.launch({ headless: true, executablePath: process.env.FOX_CHROMIUM_PATH, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base);
  const source = page.locator(`#session-tabs [data-tab-session="${sessionId}"]`);
  const active = profile => page.locator(`#session-tabs [data-profile="${profile.id}"].active`);
  await source.click();
  await active(writer).waitFor();
  await page.route('**/api/state', route => route.abort());
  await page.locator('#cli-select').click();
  await page.locator('#target-menu button').filter({ hasText: 'Codex' }).click();
  await active(reviewer).waitFor();
  assert.equal(await source.count(), 0);
  await page.locator('#cli-select').click();
  await page.locator('#target-menu button').filter({ hasText: 'Kiro' }).click();
  await active(writer).waitFor();
  assert.equal(await active(writer).getAttribute('data-tab-session'), sessionId);
  await page.locator('#account-select').click();
  await page.locator('#target-menu button').filter({ hasText: 'Second Writer' }).click();
  await active(peer).waitFor();
  assert.equal(await page.locator('#session-tabs [role=tab]').count(), 1);
  const peerSession = await active(peer).getAttribute('data-tab-session');
  const group = await active(peer).getAttribute('data-key');
  await post(`/api/instances/${peer.id}/prompt`, { sessionId: peerSession, text: 'previous peer dialogue' });
  await page.getByText('previous peer dialogue', { exact: true }).first().waitFor();
  await page.locator('#account-select').click();
  await page.getByRole('button', { name: '重置上下文', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '重置上下文', exact: true }).click();
  await page.waitForFunction(id => document.querySelector('#session-tabs [role=tab].active')?.dataset.tabSession !== id, peerSession);
  await page.getByText('previous peer dialogue', { exact: true }).first().waitFor();
  assert.equal(await active(peer).getAttribute('data-key'), group);

  const writerReply = post(`/api/instances/${writer.id}/prompt`, { sessionId, text: 'old background reply', queued: true });
  const writerPreview = `/api/instances/${writer.id}/clear?sessionId=${sessionId}`;
  await page.waitForFunction(async url => (await (await fetch(url)).json()).running === 1, writerPreview);
  await active(peer).click({ button: 'right' });
  await page.locator('#session-tab-menu [data-action=clear]').click();
  const clear = page.getByRole('dialog', { name: /^清空「/ });
  assert.match(await clear.textContent(), /3 个 CLI／账户/);
  assert.match(await clear.textContent(), /将停止 1 个/);
  await clear.getByRole('button', { name: '取消' }).click();
  await page.getByText('previous peer dialogue', { exact: true }).first().waitFor();
  await active(peer).click({ button: 'right' });
  await page.locator('#session-tab-menu [data-action=clear]').click();
  await clear.getByRole('button', { name: '清空消息' }).click();
  assert.equal((await writerReply).result.stopReason, 'cancelled');
  await page.getByText('previous peer dialogue', { exact: true }).first().waitFor({ state: 'hidden' });
  assert.equal(await active(peer).getAttribute('data-key'), group);
  assert.equal(await active(peer).locator('.tab-dot').getAttribute('data-state'), 'idle');
  await page.locator('#account-select').click();
  await page.locator('#target-menu button').filter({ hasText: 'Writer' }).filter({ hasNotText: 'Second Writer' }).click();
  await active(writer).waitFor();
  assert.notEqual(await active(writer).getAttribute('data-tab-session'), sessionId);
  assert.doesNotMatch(await page.locator('#messages').textContent(), /previous peer dialogue|old background reply/);

  // Reported quota can lag: a spent account stays selectable, and automatic switching respects that pick.
  const allowance = used => ({ usageBreakdowns: [{ resourceType: 'CREDIT', used, limit: 10 }] });
  let used = 10;
  await page.route(`**/api/instances/${peer.id}/usage`, route => route.fulfill({ json: { usage: allowance(used) } }));
  await page.route(`**/api/instances/${writer.id}/usage`, route => route.fulfill({ json: { usage: allowance(1) } }));
  await page.unroute('**/api/state');
  await page.evaluate(([id, usage]) => localStorage.setItem('fox-profile-usage', JSON.stringify({ [id]: usage })), [peer.id, allowance(10)]);
  await page.reload();
  await active(writer).waitFor();
  await page.locator('#account-select').click();
  const spentRow = page.locator('#target-menu button').filter({ hasText: 'Second Writer' });
  assert.match(await spentRow.textContent(), /额度可能已用完/);
  await spentRow.click();
  await active(peer).waitFor();
  const refreshPeer = async () => {
    const answered = page.waitForResponse(response => response.url().endsWith(`/${peer.id}/usage`));
    await page.locator('#credit-usage').click();
    await answered;
  };
  await refreshPeer();
  await page.waitForTimeout(500);
  assert.equal(await active(peer).count(), 1, 'a spent account the user picked is kept');
  used = 2; await refreshPeer();
  await page.waitForFunction(() => document.querySelector('#credit-usage').textContent.includes('8'));
  used = 10; await refreshPeer();
  await active(writer).waitFor({ timeout: 5000 });
  assert.deepEqual(errors, []);
  console.log('PASS: composer cross-CLI, resume through the CLI picker and same-CLI account switch with one tab and no follow-up state fetch');
} finally {
  await browser?.close();
  if (child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
  await fs.rm(data, { recursive: true, force: true });
}
