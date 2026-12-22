import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { acquireBrowser } from './fox-fixture.mjs';
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-path-ui-'));
const opener = path.join(dir, 'openers'); await fs.mkdir(opener);
const opened = path.join(dir, 'opened.json');
for (const name of ['xdg-open', 'open', 'explorer.exe']) await fs.writeFile(path.join(opener, name), `#!/usr/bin/env node\nrequire('fs').writeFileSync(${JSON.stringify(opened)},JSON.stringify(process.argv.slice(2)));`, { mode: 0o700 });
const shots = process.env.FOX_SCREENSHOT_DIR;
const base = 'http://127.0.0.1:14221';
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: dir, PORT: '14221', HOST: '127.0.0.1', WSL_DISTRO_NAME: '', PATH: opener + path.delimiter + process.env.PATH }, stdio: ['ignore', 'pipe', 'pipe'] });
let lease;
async function api(route, body) {
 const response = await fetch(base + '/api/' + route, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
 const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value;
}
try {
 await once(server.stdout, 'data');
 const { instance } = await api('instances', { simulation: true });
 const session = await api(`instances/${instance.id}/sessions`, {});
 const folder = path.join(session.session.cwd, 'my folder'); await fs.mkdir(folder);
 const file = path.join(folder, 'note.md'); await fs.writeFile(file, 'hello');
 lease = await acquireBrowser();
 const page = await lease.browser.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
 await page.goto(base); await page.locator(`[data-tab-session="${session.sessionId}"]`).waitFor();
 await page.waitForFunction(() => document.querySelector('#messages') && !document.querySelector('.history-loading:not(.hidden)'));
 // Use the shared renderer, including file:// links which the sanitizer normally removes.
 await page.evaluate(async ({ file, folder }) => {
  const { renderTranscriptMessage, enhanceTranscript } = await import('/features/conversation/transcript.js');
  const box = document.createElement('section');
  box.className = 'messages';
  document.body.append(box);
  const text = `[文件](<${file}:12>) [相对文件](<my%20folder/note.md#L20>) [文件 URI](file://${encodeURI(file)})\n\n\`${folder}\`\n\n[网页](https://example.com) [危险](javascript:alert(1))`;
  box.innerHTML = renderTranscriptMessage({ role: 'assistant', text, final: true }, 0);
  enhanceTranscript(box);
 }, { file, folder });
 assert.equal(await page.locator('[data-local-path]').count(), 4);
 assert.equal(await page.locator('a[href^="javascript:"]').count(), 0);
 assert.equal(await page.locator('a[href^="file:"]').count(), 0);
 const externalLink = page.getByRole('link', { name: '网页' });
 assert.equal(new URL(await externalLink.getAttribute('href')).origin, 'https://example.com');
 assert.equal(await externalLink.getAttribute('target'), '_blank');
 let popups = 0; page.on('popup', () => popups++);
 const initial = page.url();
 const openedBy = async action => {
   await fs.rm(opened, { force: true });
   await action();
   for (let i = 0; i < 40; i++) { if (await fs.stat(opened).catch(() => null)) break; await new Promise(resolve => setTimeout(resolve, 25)); }
   return JSON.parse(await fs.readFile(opened));
 };
 for (const label of ['文件', '相对文件', '文件 URI']) {
   const reference = page.getByRole('button', { name: label, exact: true });
   assert.deepEqual(await openedBy(() => reference.click()), [file], 'a click opens the file itself');
   assert.deepEqual(await openedBy(async () => {
     await reference.click({ button: 'right' });
     await page.locator('#local-path-menu').getByRole('menuitem', { name: '打开目录' }).click();
   }), [folder], 'the context menu opens its directory');
   assert.equal(await page.locator('#local-path-menu').isVisible(), false);
 }
 // The tool may be outside the rendered window. Later turns must not retarget an older link.
 const analysis = path.join(dir, 'project', 'analysis');
 await fs.mkdir(analysis, { recursive: true });
 await page.evaluate(async ({ analysis, profileId, sessionId }) => {
   const { createTranscriptRenderer } = await import('/features/conversation/transcript-renderer.js');
   const { previewMessages } = await import('/shared/policies/history-preview.js');
   const box = document.createElement('section');
   box.className = 'messages';
   document.body.append(box);
   const rows = previewMessages([
     { sessionUpdate: 'tool_call_update', toolCallId: 'write', status: 'completed', rawInput: { file_path: analysis + '/note.md' } },
     { sessionUpdate: 'agent_message_chunk', content: '`analysis/`' },
     { sessionUpdate: 'user_message_chunk', content: 'next' },
     { sessionUpdate: 'tool_call_update', toolCallId: 'later', status: 'completed', cwd: '/other' },
   ]);
   createTranscriptRenderer()(box, rows, 1, { profileId, sessionId });
 }, { analysis, profileId: instance.id, sessionId: session.sessionId });
 await fs.rm(opened, { force: true });
 await page.getByRole('button', { name: 'analysis/', exact: true }).click();
 for (let i = 0; i < 40; i++) { if (await fs.stat(opened).catch(() => null)) break; await new Promise(resolve => setTimeout(resolve, 25)); }
 assert.deepEqual(JSON.parse(await fs.readFile(opened)), [analysis]);
 // A duplicate project must wait for an explicit choice. Escape opens nothing.
 const candidates = ['/a/publish/cover.jpg', '/b/publish/cover.jpg'];
 const reveals = [];
 await page.route('**/open-directory', route => {
   const { path } = route.request().postDataJSON();
   reveals.push(path);
   return route.fulfill({ json: candidates.includes(path) ? { ok: true } : { ok: false, candidates } });
 });
 const link = page.getByRole('button', { name: '相对文件', exact: true });
 const chooser = page.getByRole('dialog', { name: '选择打开位置' });
 await link.click();
 await chooser.waitFor();
 await page.keyboard.press('Escape');
 await chooser.waitFor({ state: 'detached' });
 assert.equal(reveals.length, 1);
 await link.click();
 await chooser.waitFor();
 const openedChoice = page.waitForResponse('**/open-directory');
 await chooser.getByRole('button', { name: candidates[1] }).click();
 await openedChoice;
 assert.equal(reveals.length, 3);
 assert.equal(reveals.at(-1), candidates[1]);
 // A settled choice is not asked again.
 const again = page.waitForResponse('**/open-directory');
 await link.click(); await again;
 assert.equal(reveals.at(-1), candidates[1]); assert.equal(await chooser.count(), 0);
 // Replies show paths as attachment chips; copying gives the text as written.
 const setup = String.raw`\\wsl.localhost\Ubuntu\home\me\Fox CLI Setup 1.0.1.exe`;
 await page.evaluate(async setup => {
   const { renderTranscriptMessage } = await import('/features/conversation/transcript.js');
   window.copied = [];
   Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.copied.push(text); } } });
   const box = document.createElement('section'); box.className = 'messages'; box.id = 'chips';
   box.innerHTML = renderTranscriptMessage({ role: 'assistant', text: `安装包 \`${setup}\` 在这里，改了 \`src/a/index.js:12\` 和 \`/tmp/日志/\``, final: true }, 0);
   document.querySelector('.messages').append(box);
 }, setup);
 const chips = page.locator('#chips .prompt-file');
 assert.deepEqual(await chips.evaluateAll(nodes => nodes.map(node => [node.textContent, node.dataset.kind, !!node.querySelector('svg path')])), [['Fox CLI Setup 1.0.1.exe', 'file', true], ['src/a/index.js:12', 'code', true], ['日志', 'folder', true]]);
 // Compare the icon with the visible letters, independent of the line box and font size.
 const offsets = await chips.evaluateAll(nodes => nodes.flatMap(node => [12, 14, 18].map(size => {
   const marker = document.createElement('i');
   marker.style.display = 'inline-block';
   node.querySelector('.prompt-file-stem').append(marker);
   node.style.fontSize = size + 'px';
   const icon = node.querySelector('svg').getBoundingClientRect();
   const baseline = marker.getBoundingClientRect().bottom;
   const ctx = document.createElement('canvas').getContext('2d');
   ctx.font = '100px ' + getComputedStyle(node).fontFamily;
   const center = sample => {
     const m = ctx.measureText(sample);
     return (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
   };
   const ink = node.hasAttribute('data-cjk') ? center('中个步骤') : (center('H') + center('x')) / 2;
   marker.remove();
   node.style.removeProperty('font-size');
   return icon.top + icon.height / 2 - (baseline - ink * size / 100);
 })));
 assert.ok(offsets.every(offset => Math.abs(offset) < 0.8), JSON.stringify(offsets));
 for (const [index, text] of [[0, setup], [1, 'src/a/index.js:12']]) {
   await chips.nth(index).click({ button: 'right' });
   if (shots && !index) await page.screenshot({ path: `${shots}/chips.png` });
   await page.getByRole('menuitem', { name: '复制文本' }).click();
   assert.equal(await page.evaluate(() => window.copied.at(-1)), text);
 }
 // The composer turns the same paths into chips, pasted or typed, and leaves commands alone.
 const input = page.locator('#prompt-input'), token = `⟦路径:${encodeURIComponent(setup)}⟧`;
 const paste = text => input.evaluate((el, text) => { el.value = ''; el.focus(); const data = new DataTransfer(); data.setData('text/plain', text); el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data })); return el.value; }, text);
 assert.equal(await paste('cat /home/me/a.log | grep x'), 'cat /home/me/a.log | grep x');
 assert.equal(await paste(setup), token);
 assert.equal(await input.locator('.prompt-file').count(), 1);
 await input.evaluate(el => { el.value = ''; el.focus(); });
 await page.keyboard.type(`看 ${setup} 好`);
 assert.equal(await input.evaluate(el => el.value), `看 ${token} 好`);
 if (shots) {
   await page.screenshot({ path: `${shots}/composer.png` });
   await page.evaluate(async () => {
     const { bindLocalPaths } = await import('/features/conversation/local-paths.js');
     const root = document.createElement('section'); root.className = 'messages'; root.innerHTML = '<div data-session-context="s" data-profile-context="p"><button data-local-path="publish/cover.jpg">x</button></div>';
     document.body.append(root);
     bindLocalPaths({ root, selected: () => null, toast() {}, api: async () => ({ candidates: ['/home/ha/episodes/active/one/2026-12 海边/publish/cover.jpg', '/home/ha/episodes/active/one/2026-11 雪山/publish/cover.jpg'] }) });
     root.querySelector('button').click();
   });
   await chooser.waitFor(); await page.screenshot({ path: `${shots}/chooser.png` }); await page.keyboard.press('Escape');
 }
 assert.equal(page.url(), initial); assert.equal(popups, 0); assert.deepEqual(errors, []);
 console.log('PASS browser: local/relative/file URI links invoke OS file manager, line suffixes resolve, web links remain external and unsafe links are stripped');
} finally { await lease?.releaseBrowser(); server.kill(); await once(server, 'exit'); await fs.rm(dir, { recursive: true, force: true }); }
