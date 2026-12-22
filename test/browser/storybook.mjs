import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const directory = await mkdtemp(path.join(os.tmpdir(), 'fox-storybook-'));
const server = spawn(process.execPath, ['server.mjs'], {
  env: {
    ...process.env,
    FOX_DESKTOP: '0',
    FOX_DATA_DIR: directory,
    PORT: '0',
    HOST: '127.0.0.1'
  },
  stdio: ['ignore', 'pipe', 'pipe']
});
let browser;
try {
  const [ready] = await once(server.stdout, 'data');
  const base = 'http://127.0.0.1:' + String(ready).match(/FOX_READY:(\d+)/)[1];
  assert.ok((await fetch(base + '/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionComponents: { flow: true, storybook: true } }) })).ok);
  browser = await chromium.launch({
    executablePath: process.env.FOX_CHROMIUM_PATH,
    args: ['--no-sandbox']
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 }
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(base);
  await page.locator('#storybook-toggle').waitFor();
  const markdown = await page.evaluate(async () => {
    const { renderMarkdown } = await import('/ui/markdown.js');
    const body = JSON.stringify({ title: '协议验证', shots: [{ id: 's1', title: '镜头' }] });
    return {
      valid: renderMarkdown('```fox-storybook\n' + body + '\n```'),
      ordinary: renderMarkdown('```json\n' + body + '\n```')
    };
  });
  assert.match(markdown.valid, /data-storybook-json/);
  assert.match(markdown.ordinary, /data-storybook-json/);
  assert.match(markdown.ordinary, /data-flow-json/);
  assert.match(markdown.ordinary, /language-json/);
  assert.match(markdown.ordinary, /icons.svg#book-open/);
  assert.match(markdown.ordinary, /icons.svg#network/);
  assert.equal(await page.locator('#storybook-toggle + #flow-toggle').count(), 1);
  await page.locator('#storybook-toggle').click();
  await page.locator('.storybook-panel [data-example]').click();
  assert.equal(await page.locator('.story-main .story-image:visible').count(), 3);
  await page.locator('.storybook-panel [data-fullscreen]').click();
  await page.waitForFunction(() => document.fullscreenElement?.classList.contains('storybook-panel'));
  const fullscreenBox = await page.locator('.storybook-panel').boundingBox();
  assert.equal(fullscreenBox.width, 1440);
  assert.equal(fullscreenBox.height, 1000);
  await page.waitForFunction(() => {
    const scroll = document.querySelector('.storybook-panel .flow-scroll');
    const main = document.querySelector('.story-main').getBoundingClientRect();
    const box = scroll.getBoundingClientRect();
    return Math.abs(main.left + main.width / 2 - box.left - scroll.clientWidth / 2) < 2;
  });
  const scrollBefore = await page.locator('.storybook-panel .flow-scroll').evaluate(el => el.scrollLeft);
  await page.mouse.move(1000, 500);
  await page.mouse.down();
  await page.mouse.move(850, 430, { steps: 8 });
  await page.mouse.up();
  const scrollAfter = await page.locator('.storybook-panel .flow-scroll').evaluate(el => el.scrollLeft);
  assert.ok(scrollAfter > scrollBefore + 100);
  await page.locator('.storybook-panel [data-fullscreen]').click();
  await page.waitForFunction(() => !document.fullscreenElement);
  await page.locator('.storybook-panel [data-fullscreen]').click();
  await page.waitForFunction(() => !!document.fullscreenElement);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.fullscreenElement);
  const cardWidth = await page.locator('.story-main .story-card').first().evaluate((el) => el.getBoundingClientRect().width);
  await page.locator('.story-expand').click();
  assert.equal(await page.locator('.story-main .story-card').first().evaluate((el) => el.getBoundingClientRect().width), cardWidth);
  assert.equal(await page.locator('.story-branch .story-card:visible').count(), 2);
  await page.waitForFunction(
    () => document.querySelectorAll('.storybook-panel .flow-canvas path').length === 4
  );
  const xs = await page
    .locator('.story-main')
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().x));
  assert.ok(xs.every((x) => Math.abs(x - xs[0]) < 1));
  await page.locator('#flow-toggle').click();
  assert.equal(await page.locator('.storybook-panel').isVisible(), false);
  await page.locator('#storybook-toggle').click();
  await page.locator('.storybook-panel [data-example]').click();
  await page.route('**/story-fixture', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<html><head><link rel="stylesheet" href="/ui/index.css"></head><body><button id="storybook-toggle">故事板</button><div class="chat-body" style="--chat-indent:600px;height:850px;position:relative;margin-left:600px"><div class="workspace-bento"><template data-component-slot="workspace-panels"></template></div><textarea id="prompt-input"></textarea></div></body></html>'
    })
  );
  await page.goto(base + '/story-fixture');
  await page.route('**/api/instances/test/files?**', (route) =>
    route.fulfill({
      json: {
        kind: 'image',
        mime: 'image/png',
        data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
      }
    })
  );
  await page.route('**/api/instances/test/live?**', route => route.fulfill({
    json: route.request().url().includes('instruction=1')
      ? { instruction: 'storybook.replace 实时信箱' }
      : { revision: 0, graph: null, events: [] }
  }));
  await page.evaluate(async () => {
    const { createFlowPanel } = await import('/components/session-panels/flow-panel.js');
    const panel = createFlowPanel({
      storybook: true,
      selected: () => ({ id: 'test', sessionId: 'test' })
    });
    const raw = {
      shots: [
        {
          id: 's',
          title: '图片分镜',
          description: '文本解释',
          image: '/tmp/frame.png'
        }
      ]
    };
    window.storyTest = panel;
    window.storyMessages = [
      {
        role: 'assistant',
        text: '```fox-storybook\n' + JSON.stringify(raw) + '\n```'
      }
    ];
    panel.sync('test', window.storyMessages);
  });
  await page.locator('#storybook-toggle').click();
  assert.equal(
    await page
      .locator('.storybook-panel [data-instruction=plan] + [data-instruction=analysis]')
      .count(),
    1
  );
  for (const mode of ['plan', 'analysis']) {
    await page.locator(`.storybook-panel [data-instruction=${mode}]`).click();
    const instruction = await page.locator('#prompt-input').inputValue();
    const token = JSON.parse(decodeURIComponent(instruction.match(/⟦框图指令:([^⟧]+)⟧/)[1]));
    assert.equal(token.mode, mode);
    assert.equal(token.live, false);
    assert.match(token.text, mode === 'plan' ? /不调用图片生成能力/ : /不要求调用 AI 图片生成能力/);
    await page.locator('#prompt-input').fill('');
  }
  await page.locator('.storybook-panel [data-realtime]').check();
  for (const mode of ['plan', 'analysis']) {
    await page.locator(`.storybook-panel [data-instruction=${mode}]`).click();
    await page.waitForFunction(() => document.querySelector('#prompt-input').value.includes('⟦框图指令:'));
    const text = await page.locator('#prompt-input').inputValue();
    const token = JSON.parse(decodeURIComponent(text.match(/⟦框图指令:([^⟧]+)⟧/)[1]));
    assert.equal(token.live, true);
    assert.match(token.text, /storybook.replace/);
    await page.locator('#prompt-input').fill('');
  }
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('fox-live', { detail: {
    id: 'test', sessionId: 'test', revision: 1, events: [],
    graph: { nodes: [{ id: 'wrong', title: '框图' }], edges: [] },
    storybook: { shots: [{ id: 's', title: '实时分镜', image: '/tmp/frame.png', description: '文本解释' }] }
  } })));
  await page.waitForFunction(() => document.querySelector('.story-main').textContent.includes('实时分镜'));
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('fox-live', { detail: {
    id: 'test', sessionId: 'test', revision: 0,
    storybook: { shots: [{ id: 's', title: '过期分镜' }] }
  } })));
  assert.match(await page.locator('.story-main').textContent(), /实时分镜/);
  await page.waitForSelector('.story-image img');
  assert.equal(await page.locator('.story-description').last().textContent(), '文本解释');
  await page.locator('.story-zoom').click();
  assert.equal(await page.locator('dialog[open]').count(), 1);
  await page.locator('dialog button').click();
  await page.locator('.storybook-panel:visible .flow-detail > button').click();
  await page.locator('.flow-cite-editor .prompt-editor').fill('改成远景');
  await page.locator('.storybook-panel:visible .flow-detail > button').click();
  assert.equal(await page.locator('.flow-cite-editor').count(), 0);
  const savedNote = page.locator('.storybook-panel .flow-saved-note');
  assert.equal(await savedNote.textContent(), '改成远景');
  await page.waitForFunction(() => {
    const saved = document.querySelector('.storybook-panel .flow-saved-note');
    const note = document.querySelector('.storybook-panel .flow-note');
    return saved && note && getComputedStyle(saved).color === getComputedStyle(note).color;
  });
  await savedNote.click();
  assert.equal(await page.locator('.flow-cite-editor .prompt-editor').evaluate(el => el.value), '改成远景');
  await page.locator('.storybook-panel:visible .flow-detail > button').click();
  assert.equal(await savedNote.count(), 1);

  await page.evaluate(() => storyTest.sync('other', []));
  await page.evaluate(() => storyTest.sync('test', storyMessages));
  assert.equal(await page.locator('.storybook-panel:visible .story-main').count(), 1);
  const headingPadding = await page.evaluate(() => {
    const heading = document.createElement('div');
    heading.className = 'queue-heading';
    heading.textContent = '任务队列 1';
    document.querySelector('.chat-body').append(heading);
    const style = getComputedStyle(heading);
    const padding = [style.paddingTop, style.paddingBottom];
    heading.remove();
    return padding;
  });
  assert.equal(headingPadding[0], headingPadding[1]);
  assert.ok(parseFloat(headingPadding[0]) > 0);
  assert.deepEqual(errors, []);
  console.log('storybook browser passed');
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await once(server, 'exit');
  await rm(directory, { recursive: true, force: true, maxRetries: 5 });
}
