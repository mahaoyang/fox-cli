import assert from 'node:assert/strict';
import path from 'node:path';
import { startFox } from './fox-fixture.mjs';

const { browser, base, api, close } = await startFox({ FOX_FIXTURE_CONTEXT: '1' });
try {
  const {instance} = await api('instances',{provider:'codex',name:'Context',codexPath:path.resolve('test/fixtures/codex.mjs')});
  const route = `instances/${instance.id}`;
  const { sessionId } = await api(route+'/sessions',{}); await api(route+'/prompt',{sessionId,text:'context counters'});
  const page=await browser.newPage({viewport:{width:1200,height:900}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base);await page.waitForFunction(()=>document.querySelector('#context-usage').getAttribute('aria-label')==='上下文 12.0%');
  const title=await page.locator('#context-usage').getAttribute('title');
  assert.match(title,/已用 22,560 tokens/);assert.match(title,/余量 77,440 tokens/);assert.match(title,/总量 100,000 tokens/);assert.match(title,/12,000 token 固定基线/);
  assert.match(title,/最近请求.*未命中输入 1,000.*缓存读 19,000/);
  await page.reload();await page.waitForFunction(()=>document.querySelector('#context-usage').getAttribute('aria-label')==='上下文 12.0%');
  await page.locator('#current-model').click();await page.locator('#model-menu [data-model-pick]').filter({hasText:'Model B'}).click();
  await page.waitForFunction(()=>document.querySelector('#context-usage').getAttribute('aria-label')==='上下文 —');
  assert.deepEqual(errors,[]);
  console.log('Context UI: native counters and Codex percentage, reload/resume and model invalidation PASS');
} finally { await close(); }
