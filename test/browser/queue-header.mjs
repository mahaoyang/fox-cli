import assert from 'node:assert/strict';
import { readPublicAsset } from './fixture-files.mjs';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const browser = await chromium.launch({ ...(process.env.FOX_CHROMIUM_PATH ? { executablePath: process.env.FOX_CHROMIUM_PATH } : {}), headless: true, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://fox.test/**', async route => {
    const url = new URL(route.request().url());
    if(url.pathname === '/') return route.fulfill({ contentType:'text/html', body:'<meta charset="utf-8"><div class="chat-body"><div id="prompt-queue"><div class="queue-heading"><span id="queue-attention"></span><button id="queue-collapse"><svg><use></use></svg><span></span></button><button id="queue-resume"></button></div></div></div>' });
    return route.fulfill({contentType:'text/javascript',body:await readPublicAsset(url.pathname)});
  });
  await page.goto('http://fox.test/');
  await page.evaluate(async()=>{
    const {createQueueView}=await import('/features/composer/queue-view.js');
    window.queueState={busy:true,queueDraining:true,queueMayContinue:true};
    window.queueEntries=[{id:'a',text:'pending'}];
    window.queueActivity={};
    window.view=createQueueView({state:queueState,selected:()=>({id:'p',sessionId:'s',status:'running'}),activeQueue:()=>queueEntries,saveDraft(){},persistChatWork(){},beginEdit:async()=>()=>{},activityFor:()=>queueActivity});
    view.renderQueue();
  });
  const button=page.locator('#queue-resume');
  assert.equal(await button.getAttribute('aria-pressed'),'true');
  assert.equal(await button.locator('use').getAttribute('href'),'/icons.svg#square');
  assert.ok(await button.isVisible(),'stop remains available while AI is busy');
  await page.locator('#queue-collapse').click();
  assert.ok(await button.isVisible(),'collapsed queue keeps its run/stop control');
  await page.evaluate(()=>{queueState.queueMayContinue=false;view.renderQueue();});
  assert.equal(await button.locator('use').getAttribute('href'),'/icons.svg#play');
  assert.equal(await button.getAttribute('aria-label'),'运行队列');
  await page.evaluate(() => {
    queueActivity.queuePauseReason = 'user';
    view.renderQueue();
  });
  assert.equal(await page.locator('#queue-attention').textContent(), '队列已暂停');
  await page.evaluate(() => {
    queueEntries.length = 0;
    queueActivity.queueAttention = '队列任务结果待核实';
    view.renderQueue();
  });
  assert.ok(await page.locator('#prompt-queue').isVisible());
  assert.equal(await page.locator('#queue-attention').textContent(), '队列任务结果待核实');
  assert.deepEqual(errors,[]);
  console.log('PASS: queue header Lucide run/stop reflects intent while busy and collapsed');
} finally {await browser.close();}
