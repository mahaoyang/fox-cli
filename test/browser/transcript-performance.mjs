import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const browser = await chromium.launch({ ...(process.env.FOX_CHROMIUM_PATH ? { executablePath: process.env.FOX_CHROMIUM_PATH } : {}), headless: true, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage();
  await page.route('http://fox.test/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="messages"></div><script src="/vendor/marked.js"></script><script src="/vendor/purify.js"></script>' });
    const body = await fs.readFile(new URL('../../public' + pathname, import.meta.url));
    await route.fulfill({ contentType: 'text/javascript', body });
  });
  await page.goto('http://fox.test/');
  const result = await page.evaluate(async () => {
    const { createTranscriptRenderer } = await import('/modules/transcript-renderer.js');
    const render = createTranscriptRenderer(), box = document.querySelector('#messages');
    let parses = 0;
    const parse = marked.parse;
    globalThis.marked = { ...marked, parse: (...args) => { parses++; return parse(...args); } };
    const messages = Array.from({ length: 100 }, (_, i) => ({ role: 'assistant', text: 'message ' + i, final: true }));
    messages.push({ role: 'tool', title: 'command', output: 'first', status: 'in_progress' });
    render(box, messages, 0);
    const stable = box.firstChild, tool = box.lastChild;
    tool.open = true;
    const initialParses = parses;
    for (let i = 0; i < 100; i++) { messages.at(-1).output += 'x'; render(box, messages, 0); }
    const extraParses = parses - initialParses;
    const retained = stable === box.firstChild, open = box.lastChild.open;
    messages.push({ role: 'assistant', text: 'stream' });
    render(box, messages, 0, { busy: true, pending: '<div>waiting</div>' });
    render(box, messages, 0);
    render(box, messages, 50);
    render(box, messages, 0);
    const restored = box.children.length === messages.length && box.firstChild.textContent.includes('message 0');
    render(box, [{ role: 'user', text: 'new session' }], 0);
    return { initialParses, extraParses, retained, open, restored, switched: box.children.length === 1 && box.textContent.includes('new session') };
  });
  assert.deepEqual(result, { initialParses: 100, extraParses: 0, retained: true, open: true, restored: true, switched: true });
  console.log('PASS: 100 tool deltas cause zero historical Markdown parses; DOM identity, disclosure state, pending removal, earlier history and session switch preserved');
} finally { await browser.close(); }
