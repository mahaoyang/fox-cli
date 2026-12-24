import assert from 'node:assert/strict';
import { readPublicAsset } from './fixture-files.mjs';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const browser = await chromium.launch({ ...(process.env.FOX_CHROMIUM_PATH ? { executablePath: process.env.FOX_CHROMIUM_PATH } : {}), headless: true, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://fox.test/**', async route => {
    const url = new URL(route.request().url());
    if(url.pathname === '/') return route.fulfill({ contentType:'text/html', body:'<meta charset="utf-8"><style>.hidden{display:none}</style><div class="chat-body"><div id="prompt-queue"><div class="queue-heading"><button id="queue-collapse"><svg><use></use></svg><span></span></button><button id="queue-resume"></button><span id="queue-attention" class="queue-attention hidden"></span></div></div></div>' });
    return route.fulfill({contentType:'text/javascript',body:await readPublicAsset(url.pathname)});
  });
  await page.goto('http://fox.test/');
  await page.evaluate(async()=>{
    const {createQueueView}=await import('/features/composer/queue-view.js');
    window.queueState={busy:true,queueDraining:true,queueMayContinue:true};
    window.queueEntries=[{id:'a',text:'pending'}];
    window.queueActivity={};
    window.queueSaves=0;
    window.view=createQueueView({state:queueState,selected:()=>({id:'p',sessionId:'s',status:'running'}),activeQueue:()=>queueEntries,captureView:()=>()=>true,persistChatWork(){queueSaves++;},beginEdit:async()=>()=>{},activityFor:()=>queueActivity});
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
  assert.equal(await page.locator('#queue-attention').textContent(), '');
  assert.ok(!(await page.locator('#queue-attention').isVisible()), 'user pause relies on the play button without extra notice text');
  await page.evaluate(() => {
    queueEntries.length = 0;
    queueActivity.queueResultAttention = '请求结果待核实：提供商未确认停止';
    view.renderQueue();
  });
  assert.ok(!(await page.locator('#prompt-queue').isVisible()), 'previous result stays out of the header during the next reply');
  await page.evaluate(() => {
    queueState.queueDraining = false;
    view.renderQueue();
  });
  assert.ok(await page.locator('#prompt-queue').isVisible(), 'a terminal uncertainty remains visible when no successor has started');
  assert.equal(await page.locator('#queue-attention').textContent(), '请求结果待核实：提供商未确认停止');
  await page.evaluate(() => {
    queueState.queueDraining = true;
    queueActivity.queueAttention = '队列编辑未保存';
    view.renderQueue();
  });
  assert.equal(await page.locator('#queue-attention').textContent(), '队列编辑未保存', 'live queue errors stay visible during execution');
  await page.evaluate(() => {
    queueState.queueDraining = false;
    queueActivity.queueAttention = '';
    queueActivity.queueResultAttention = '';
    view.renderQueue();
  });
  assert.ok(!(await page.locator('#prompt-queue').isVisible()), 'successful completion leaves the empty queue hidden');
  assert.equal(await page.evaluate(() => queueSaves), 0, 'queue snapshots and layout changes do not save work');
  await page.evaluate(() => {
    queueEntries.push({ id: 'b', text: 'remove this item' });
    view.renderQueue();
  });
  await page.locator('.queue-cancel').click();
  assert.equal(await page.evaluate(() => queueSaves), 1, 'removing an entry explicitly saves the queue');
  assert.equal(await page.locator('.queue-row').count(), 0);
  await page.evaluate(() => {
    queueEntries.push({ id: 'returned', text: 'first copy' });
    view.renderQueue();
    queueEntries[0] = { id: 'returned', text: 'server copy' };
    view.renderQueue();
  });
  assert.ok(!await page.locator('#prompt-queue').evaluate(panel => panel.classList.contains('is-arriving')), 'paused queue shows its controls immediately');
  await page.locator('.queue-edit').dblclick();
  assert.equal(await page.locator('.queue-editor').evaluate(editor => editor.value), 'server copy');
  assert.deepEqual(errors,[]);
  console.log('PASS: queue header Lucide run/stop reflects intent while busy and collapsed');
} finally {await browser.close();}
