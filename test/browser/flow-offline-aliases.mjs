import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-offline-flow-'));
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DESKTOP: '0', FOX_DATA_DIR: directory, PORT: '0', HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let browser;
try {
  const [ready] = await once(server.stdout, 'data');
  browser = await chromium.launch({ executablePath: process.env.FOX_CHROMIUM_PATH, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + String(ready).match(/FOX_READY:(\d+)/)[1]);
  const result = await page.evaluate(async () => {
    const { registerMarkdownExtension, renderMarkdown } = await import('/ui/markdown.js');
    const { createFlowPanel } = await import('/components/session-panels/flow-panel.js');
    registerMarkdownExtension((await import('/components/session-panels/panel-markdown.js')).panelMarkdown({ flow: true }));
    document.body.innerHTML = '<button id="flow-toggle"></button><div class="chat-body"><div class="workspace-bento"><template data-component-slot="workspace-panels"></template></div><textarea id="prompt-input"></textarea></div>';
    const panel = createFlowPanel();
    const text = '```fox-flow\n' + JSON.stringify({ title: '升级回溯', nodes: [{ id: 'install', title: '安装', status: 'done' }, { id: 'effective', title: '验证生效', status: 'waiting' }], edges: [{ source: 'install', target: 'effective' }] }) + '\n```';
    panel.sync('offline', [{ role: 'assistant', text }]);
    document.querySelector('#flow-toggle').click();
    const output = document.createElement('div');
    output.innerHTML = renderMarkdown(text);
    document.body.append(output);
    return { cards: document.querySelectorAll('.flow-card').length, history: output.querySelectorAll('[data-flow-json]').length, code: output.querySelectorAll('pre').length };
  });
  assert.deepEqual(result, { cards: 2, history: 1, code: 0 });
  await page.waitForFunction(() => document.querySelectorAll('.flow-canvas path').length === 1);
  console.log('PASS browser: offline source/target graph renders cards, edge and history action');
} finally {
  await browser?.close();
  if (server.exitCode === null) { const exited = once(server, 'exit'); server.kill(); await exited; }
  await fs.rm(directory, { recursive: true, force: true });
}
