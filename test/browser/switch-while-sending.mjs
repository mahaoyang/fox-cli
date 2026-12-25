import assert from 'node:assert/strict';
import { startFox } from './fox-fixture.mjs';

// Switching CLI right after sending must neither lose the message nor trap the user in the pending switch.
const { browser, base, api, close } = await startFox();
try {
  const source = (await api('instances', { name: 'Source', provider: 'kiro', simulation: true })).instance;
  await api('instances', { name: 'Target', provider: 'codex', simulation: true });
  const page = await browser.newPage(), errors = [], prompts = [];
  page.on('pageerror', error => errors.push(error.message));
  let failCreation = false, releaseCreation, releasePrompt;
  await page.route('**/sessions', async route => {
    await new Promise(resolve => { releaseCreation = resolve; });
    if (failCreation) await route.fulfill({ status: 500, json: { error: '创建失败测试' } });
    else await route.continue();
  });
  // Holding the request keeps the session busy for as long as the test needs.
  await page.route('**/prompt', async route => {
    prompts.push(route.request().postDataJSON());
    await new Promise(resolve => { releasePrompt = resolve; });
    await route.continue();
  });
  const until = async read => {
    for (let i = 0; i < 100 && !read(); i++) await page.waitForTimeout(50);
    assert.ok(read(), 'the held request never arrived');
  };
  const account = page.locator('#account-select'), input = page.locator('#prompt-input');
  const pickCli = async name => {
    await page.locator('#cli-select').click();
    await page.locator('#target-menu button').filter({ hasText: name }).click();
  };
  const shows = text => page.waitForFunction(value => document.querySelector('#account-select').textContent === value, text);
  const send = async text => { await input.fill(text); await input.press('Enter'); };
  const sessions = async () => (await api('state')).instances.find(item => item.id === source.id).conversations;

  await page.goto(base);
  await page.waitForFunction(() => document.querySelector('#status-chip').textContent.includes('已连接'));
  if (await account.textContent() !== 'Source') { await pickCli('Kiro'); await shows('Source'); }

  // A failed first message: its draft follows the pick, as with any unsent draft.
  failCreation = true;
  await send('创建失败的消息');
  await until(() => releaseCreation);
  await pickCli('Codex');
  await shows('Source → Target');
  releaseCreation(); releaseCreation = undefined;
  await shows('Target');
  assert.equal(await input.evaluate(element => element.value), '创建失败的消息');
  await pickCli('Kiro');
  await shows('Source');
  failCreation = false;

  // While the first session is being created, the pick waits and the current CLI cancels it.
  await input.fill('');
  await send('首条消息');
  await until(() => releaseCreation);
  await pickCli('Codex');
  await shows('Source → Target');
  await pickCli('Kiro');
  await shows('Source');
  await pickCli('Codex');
  await shows('Source → Target');
  releaseCreation();
  await until(() => releasePrompt);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].text, '首条消息');
  assert.equal((await sessions()).length, 1);
  assert.equal(prompts[0].sessionId, (await sessions())[0].sessionId);
  assert.equal(await account.textContent(), 'Source → Target', 'the pick survives session creation');

  // Same while the reply is running, and the cancelled pick must not fire afterwards.
  await pickCli('Kiro');
  await shows('Source');
  await pickCli('Codex');
  await shows('Source → Target');
  releasePrompt();
  await page.waitForFunction(() => document.querySelector('#account-select').textContent === 'Target', undefined, { timeout: 20000 });
  await page.locator('#messages').getByText('首条消息', { exact: true }).first().waitFor();

  // Returning reopens the original session.
  await pickCli('Kiro');
  await shows('Source');
  await page.locator(`#session-tabs [data-tab-session="${prompts[0].sessionId}"].active`).waitFor();
  await page.locator('#messages').getByText('首条消息', { exact: true }).first().waitFor();
  assert.equal(await page.locator('#session-tabs [role=tab]').count(), 1);

  // A started transfer lands first, then a pick made meanwhile brings the user back.
  let releaseTransfer, transfers = 0;
  await page.route('**/transfer', async route => {
    if (++transfers === 1) await new Promise(resolve => { releaseTransfer = resolve; });
    await route.continue();
  });
  await pickCli('Codex');
  await until(() => releaseTransfer);
  await pickCli('Kiro');
  releaseTransfer();
  await until(() => transfers === 2);
  await page.locator(`#session-tabs [data-tab-session="${prompts[0].sessionId}"].active`).waitFor();
  await shows('Source');
  assert.equal(await page.locator('#session-tabs [role=tab]').count(), 1);
  assert.deepEqual(errors, []);
  console.log('PASS browser: switching CLI while sending keeps the message, can be cancelled and returns to the same session');
} finally {
  await close();
}
