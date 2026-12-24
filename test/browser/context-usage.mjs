import assert from 'node:assert/strict';
import path from 'node:path';
import { startFox } from './fox-fixture.mjs';

const { browser, base, api, close } = await startFox({ FOX_FIXTURE_CONTEXT: '1', FOX_FIXTURE_COMPACT_MS: '1000' });
try {
  const {instance} = await api('instances',{provider:'codex',name:'Context',codexPath:path.resolve('test/fixtures/codex.mjs')});
  const route = `instances/${instance.id}`;
  const { sessionId } = await api(route+'/sessions',{}); await api(route+'/prompt',{sessionId,text:'context counters'});
  const page=await browser.newPage({viewport:{width:1200,height:900}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base);await page.waitForFunction(()=>document.querySelector('#context-usage').getAttribute('aria-label')==='压缩上下文，已用 12.0%');
  const title=await page.locator('#context-usage').getAttribute('title');
  assert.equal(title,'上下文已用 12.0%\n22.6K / 100K tokens\n本轮：1 次请求，输入 20K（缓存 95%），输出 2.6K\n百分比同 Codex 终端，不计固定占用的 12K\n点击压缩');
  await page.reload();await page.waitForFunction(()=>document.querySelector('#context-usage').getAttribute('aria-label')==='压缩上下文，已用 12.0%');
  await page.locator('#prompt-input').fill('queue compaction');
  await page.locator('#prompt-input').press('Enter');
  await page.locator('#cancel-reply').waitFor();
  await page.locator('#context-usage').click();
  await page.locator('.queue-edit[title="压缩"]').waitFor();
  const percentage = page.locator('.context-percentage');
  assert.equal(await percentage.isVisible(), true);
  assert.equal(await percentage.textContent(), '12.0%');
  const gaugeWidth = () => page.locator('#context-usage').evaluate(el => el.getBoundingClientRect().width);
  const restingWidth = await gaugeWidth();
  const shareWidths = await percentage.evaluate(el => {
    const text = el.textContent, button = el.closest('button');
    const widths = ['—', '0.0%', '99.9%'].map(value => { el.textContent = value; return button.getBoundingClientRect().width; });
    el.textContent = text;
    return widths;
  });
  for (const width of shareWidths) assert.ok(Math.abs(width - restingWidth) < 0.5, `unknown and short shares keep the width: ${shareWidths} vs ${restingWidth}`);
  await page.locator('#context-usage.is-compacting').waitFor();
  await page.waitForFunction(() => {
    const share = document.querySelector('.context-percentage');
    return getComputedStyle(share).webkitTextFillColor === 'rgba(0, 0, 0, 0)' && getComputedStyle(share, '::before').opacity === '1';
  });
  assert.equal(await gaugeWidth(), restingWidth, 'compacting keeps the button width');
  await page.locator('#context-usage:not(.is-compacting)').waitFor();
  assert.equal(await gaugeWidth(), restingWidth, 'finishing keeps the button width');
  assert.equal(await percentage.textContent(), '12.0%');
  await page.locator('#cancel-reply').waitFor({ state: 'hidden' });
  await page.locator('#current-model').click();await page.locator('#model-menu [data-model-pick]').filter({hasText:'Model B'}).click();
  await page.waitForFunction(()=>document.querySelector('#context-usage').getAttribute('aria-label')==='压缩上下文，已用未知');
  assert.deepEqual(errors,[]);
  console.log('Context UI: native counters and Codex percentage, reload/resume and model invalidation PASS');
} finally { await close(); }
