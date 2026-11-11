import { readPublicAsset } from './fixture-files.mjs';
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const browser = await chromium.launch({ ...(process.env.FOX_CHROMIUM_PATH ? { executablePath: process.env.FOX_CHROMIUM_PATH } : {}), headless: true, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://fox.test/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<style>.quiet-hidden { display:none }</style><div id="messages"></div><script src="/vendor/marked.js"></script><script src="/vendor/purify.js"></script>' });
    await route.fulfill({ contentType: 'text/javascript', body: await readPublicAsset(pathname) });
  });
  await page.goto('http://fox.test/');
  await page.evaluate(async () => {
    const { createTranscriptRenderer } = await import('/modules/transcript-renderer.js');
    const render = createTranscriptRenderer(), box = document.querySelector('#messages');
    // Native Droid emits thought and answer blocks with the same messageId.
    const messages = [{ role: 'user', text: 'Fix the sword' }, { role: 'thought', messageId: 'native-1', text: 'Checking the sword' }];
    globalThis.fixture = { render, box, messages };
    render(box, messages, 0, { busy: true, quiet: true });
    messages.push({ role: 'assistant', messageId: 'native-1', text: 'Sword repaired' });
    render(box, messages, 0, { busy: true, quiet: true });
  });
  await assertReply();
  await page.evaluate(() => {
    const { render, box, messages } = fixture;
    messages.at(-1).text += ' successfully'; messages.at(-1).final = true;
    render(box, messages, 0, { quiet: true });
  });
  await assertReply();
  await page.locator('.quiet-summary').click();
  assert.equal(await page.locator('.thought-card.quiet-hidden').count(), 0);
  await assertReply();
  // Replaying persisted history, including copies from different origins, must
  // preserve each reply and give viewport anchors the exact same identity.
  const replay = await page.evaluate(async () => {
    const { render, box, messages } = fixture;
    const replay = [...messages.map(m => ({ ...m, historyOrigin: 'imported' })), ...messages.map(m => ({ ...m }))];
    render(box, replay, 0, { quiet: true, owner: 'reload' });
    const keys = [...box.querySelectorAll('[data-message-key]')].map(node => node.dataset.messageKey);
    const { createTranscriptWindow } = await import('/modules/transcript-window.js');
    const window = createTranscriptWindow();
    const long = [{ ...messages[1], text: 'long\n'.repeat(200) }, ...messages.slice(2)];
    const { transcriptKey } = await import('/modules/transcript-key.js');
    window.range(long, 100, 100);
    return { count: keys.length, unique: new Set(keys).size, anchor: window.range(long, 100, 100, long, transcriptKey(long[0], 0)) };
  });
  assert.deepEqual(replay, { count: 6, unique: 6, anchor: 0 });
  assert.equal(await page.locator('.message.assistant:visible').count(), 2);
  await page.evaluate(() => {
    const { render, box } = fixture;
    const messages = [
      { role: 'thought', messageId: 'native-tool-turn', text: 'Reading file' },
      { role: 'tool', toolCallId: 'read-1', title: 'Read example.txt', status: 'in_progress', input: '{"file_path":"example.txt"}' },
    ];
    render(box, messages, 0, { busy: true, quiet: true, owner: 'tools' });
    messages[1].status = 'completed'; messages[1].output = 'file contents';
    messages.push({ role: 'assistant', messageId: 'native-tool-turn', text: 'File checked', final: true });
    render(box, messages, 0, { quiet: true, owner: 'tools' });
  });
  assert.equal(await page.locator('.tool-card.quiet-hidden').count(), 1);
  assert.equal(await page.locator('.message.assistant:visible').count(), 1);
  await page.locator('.quiet-summary').click();
  assert.equal(await page.locator('.tool-card.quiet-hidden').count(), 0);
  assert.equal(await page.locator('.tool-status').getAttribute('data-status'), 'completed');
  assert.match(await page.locator('.tool-input').textContent(), /example.txt/);
  assert.match(await page.locator('.tool-card').textContent(), /file contents/);
  assert.deepEqual(errors, []);
  console.log('PASS Factory replies: shared thought/reply IDs, streaming, quiet folding, history replay, imported origins, viewport anchors and tool cards');
  async function assertReply() {
    assert.equal(await page.locator('.message.assistant:visible').count(), 1);
    assert.match(await page.locator('.message.assistant').innerText(), /Sword repaired/);
    assert.equal(await page.locator('.message.assistant.quiet-hidden').count(), 0);
    assert.equal(await page.locator('.thought-card').count(), 1);
  }
} finally { await browser.close(); }
