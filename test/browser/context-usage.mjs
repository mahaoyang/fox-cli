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
  const samples = await percentage.evaluate(share => {
    const whole = share.querySelector('.context-digits'), text = whole.textContent;
    const suffix = document.createRange();
    suffix.selectNodeContents(share.lastChild);
    const samples = ['', '1', '45', '99', '100', '≈45'].map(value => {
      whole.textContent = value;
      return {
        value, width: share.closest('button').getBoundingClientRect().width,
        suffixX: suffix.getBoundingClientRect().x, slot: whole.getBoundingClientRect().width
      };
    });
    whole.textContent = text;
    return samples;
  });
  for (const sample of samples) {
    if (sample.value.length <= 2) {
      assert.ok(Math.abs(sample.width - restingWidth) < 0.5);
      assert.equal(sample.suffixX, samples[0].suffixX);
    } else {
      assert.ok(sample.slot > samples[0].slot);
    }
  }
  await page.locator('#context-usage.is-compacting').waitFor();
  const waitForPlaceholder = () => page.waitForFunction(() => {
    const share = document.querySelector('.context-percentage');
    const transparent = 'rgba(0, 0, 0, 0)';
    const value = share.querySelector('.context-value');
    return share.lastChild.textContent === '%' && getComputedStyle(share).webkitTextFillColor !== transparent
      && getComputedStyle(value).webkitTextFillColor === transparent
      && getComputedStyle(value, '::before').opacity === '1';
  });
  await waitForPlaceholder();
  const block = await percentage.locator('.context-value').evaluate(el => {
    const style = getComputedStyle(el, '::before');
    return {
      width: parseFloat(style.width), slot: el.getBoundingClientRect().width, gap: parseFloat(style.right),
      height: parseFloat(style.height), font: parseFloat(style.fontSize),
      radius: parseFloat(style.borderRadius), stripes: style.backgroundImage
    };
  });
  assert.ok(block.gap > 2 && Math.abs(block.width + 2 * block.gap - block.slot) < .5);
  assert.ok(Math.abs(block.height - block.font * .875) < .5);
  assert.equal(block.radius, 2);
  assert.match(block.stripes, /repeating-linear-gradient/);
  // Where the shade changes it ramps: a hard edge flips whole pixels between frames, which reads as flicker.
  const stops = [...block.stripes.matchAll(/([a-z]+\([^()]*\))((?:\s+[\d.]+px)+)/g)].flatMap(([, color, at]) => at.trim().split(/\s+/).map(px => ({ color, px: parseFloat(px) })));
  assert.ok(stops.length >= 4, block.stripes);
  for (const [index, stop] of stops.slice(1).entries()) if (stop.color !== stops[index].color) assert.ok(stop.px - stops[index].px > .9, block.stripes);
  await page.waitForFunction(first => getComputedStyle(document.querySelector('.context-value'), '::before').backgroundImage !== first,
    block.stripes, { timeout: 900 }); // The placeholder stripes flow while compacting.
  assert.equal(await gaugeWidth(), restingWidth, 'compacting keeps the button width');
  await page.locator('#context-usage:not(.is-compacting)').waitFor();
  assert.equal(await gaugeWidth(), restingWidth, 'finishing keeps the button width');
  assert.equal(await percentage.textContent(), '12.0%');
  await page.locator('#cancel-reply').waitFor({ state: 'hidden' });
  await page.locator('#current-model').click();await page.locator('#model-menu [data-model-pick]').filter({hasText:'Model B'}).click();
  await page.waitForFunction(()=>document.querySelector('#context-usage').getAttribute('aria-label')==='压缩上下文，已用未知');
  await waitForPlaceholder();
  assert.equal(await gaugeWidth(), restingWidth, 'unknown usage keeps the button width');
  assert.deepEqual(errors,[]);
  console.log('Context UI: native counters and Codex percentage, reload/resume and model invalidation PASS');
} finally { await close(); }
