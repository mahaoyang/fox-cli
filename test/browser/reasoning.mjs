const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'fox-file-ui-'));
const port=14210, base=`http://127.0.0.1:${port}`;
const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,FOX_DATA_DIR:dir,PORT:String(port),HOST:'127.0.0.1'},stdio:['ignore','pipe','pipe']});
let browser;
async function api(url,data,method=data?'POST':'GET') {const r=await fetch(base+'/api/'+url,{method,headers:{'content-type':'application/json'},body:data?JSON.stringify(data):undefined});const v=await r.json();assert.ok(r.ok,JSON.stringify(v));return v;}
try {
 await once(server.stdout,'data');
 await api('settings',{tools:{kiro:{reasoningEffort:'high'}}},'PATCH');
 const {instance}=await api('instances',{provider:'kiro',name:'Depth Test',simulation:true});
 const route='instances/'+instance.id, session=await api(route+'/sessions',{});
 assert.equal(session.session.configOptions[1].currentValue,'high');
 await api('settings',{tools:{kiro:{reasoningEffort:'low'}}},'PATCH');
 await api(route,{settings:{reasoningEffort:'low'}},'PATCH');
 browser=await chromium.launch({...(process.env.FOX_CHROMIUM_PATH?{executablePath:process.env.FOX_CHROMIUM_PATH}:{}),headless:true,args:['--no-sandbox']});
 const page=await browser.newPage({viewport:{width:1200,height:900}}), errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base);
 await page.locator('#current-effort').waitFor({state:'visible'});
 assert.match(await page.locator('#current-effort').innerText(),/高/);
 for (const width of [1920, 1200]) {
  await page.setViewportSize({ width, height: 900 });
  const labels = await page.evaluate(async () => {
    const buttons = ['account-select', 'model-label', 'effort-label'].map(id => document.getElementById(id));
    const rate = document.getElementById('model-rate');
    const originalRate = rate.textContent;
    rate.textContent = '· 0.3×';
    const original = buttons.map(button => button.innerHTML);
    const measure = async values => {
      buttons.forEach((button, i) => { button.textContent = values[i]; });
      await Promise.resolve();
      return buttons.map(button => [button.offsetWidth, getComputedStyle(button).maskImage !== 'none']);
    };
    const long = await measure(buttons.map(() => '长'.repeat(40)));
    const example = await measure(['Claude Code Local', 'Sonnet 5.5', '中']);
    const fade = getComputedStyle(buttons[1]).maskImage;
    const rateBox = rate.getBoundingClientRect();
    const rateGap = rateBox.left - buttons[1].getBoundingClientRect().right;
    const rateVisible = rateBox.width > 0 && rateGap >= 0
      && rateBox.right <= rate.parentElement.getBoundingClientRect().right && getComputedStyle(rate).maskImage === 'none';
    rate.textContent = '';
    const emptyWidth = rate.offsetWidth;
    const effortGap = document.getElementById('current-effort').getBoundingClientRect().left
      - buttons[1].getBoundingClientRect().right;
    const short = await measure(['本地', 'Sonnet', '持久']);
    const shortGap = document.getElementById('current-effort').getBoundingClientRect().left
      - buttons[1].getBoundingClientRect().right;
    buttons.forEach((button, i) => { button.innerHTML = original[i]; });
    rate.textContent = originalRate;
    return { fade, shortGap, rateGap, long, example, short, rateVisible, emptyWidth, effortGap, accountFont: parseFloat(getComputedStyle(buttons[0]).fontSize) };
  });
  assert.match(labels.fade, /rgba\(0, 0, 0, 0\)\)$/);
  assert.ok(labels.rateVisible);
  assert.equal(labels.emptyWidth, 0);
  assert.ok(labels.effortGap >= 3 && labels.effortGap < labels.shortGap);
  assert.equal(labels.rateGap, labels.effortGap);
  assert.ok(labels.example[0][0] <= Math.ceil(4.5 * labels.accountFont));
  assert.equal(labels.example[1][0], labels.example[0][0]);
  assert.equal(labels.long[2][0], Math.round(labels.accountFont));
  assert.deepEqual(labels.short[2], labels.long[2]);
  assert.deepEqual(labels.example.map(([, faded]) => faded), [true, true, false]);
  labels.short.slice(0, 2).forEach(([width, faded], i) => {
    assert.ok(width > 0 && width < labels.long[i][0], JSON.stringify(labels));
    assert.equal(faded, false);
    assert.equal(labels.long[i][1], true);
  });
 }
 await page.locator('#current-effort').click();
 await page.locator('[data-depth="low"]').click();
 await page.waitForFunction(()=>document.querySelector('#current-effort').textContent.includes('低'));
 // Menu updates must release the inline control without a reload.
 await page.locator('#current-effort').click();
 await page.locator('[data-depth="high"]').click();
 await page.waitForFunction(()=>document.querySelector('#current-effort').textContent.includes('高') && !document.querySelector('#current-effort').disabled);
 await page.locator('#current-effort').click();
 await page.locator('[data-depth="low"]').click();
 await page.waitForFunction(()=>document.querySelector('#current-effort').textContent.includes('低') && !document.querySelector('#current-effort').disabled);
 // Changes during a running reply take effect only after it completes.
 await page.locator('#prompt-input').fill('测试回复期间切换');
 await page.locator('#prompt-input').press('Enter');
 await page.locator('#cancel-reply').waitFor({state:'visible'});
 await page.locator('#current-effort').click();
 await page.locator('[data-depth="high"]').click();
 await page.waitForFunction(()=>document.querySelector('#current-effort').classList.contains('setting-pending'));
 assert.equal(await page.locator('#current-model').evaluate(el=>el.classList.contains('setting-pending')),false);
 assert.doesNotMatch(await page.locator('#current-model').innerText(),/待生效/);
 let during=await api('state');
 assert.equal(during.instances.find(i=>i.id===instance.id).conversations.find(c=>c.sessionId===session.sessionId).session.configOptions[1].currentValue,'low');
 await page.waitForFunction(()=>!document.querySelector('#current-effort').classList.contains('setting-pending') && document.querySelector('#current-effort').textContent.includes('高'),null,{timeout:60000});
 // Compaction follows the same rule and persists the new session setting.
 await page.locator('#compact-button').click();
 await page.locator('#compact-elapsed').waitFor({state:'visible'});
 await page.locator('#current-effort').click();
 await page.locator('[data-depth="low"]').click();
 await page.waitForFunction(()=>document.querySelector('#current-effort').classList.contains('setting-pending'));
 assert.equal(await page.locator('#current-model').evaluate(el=>el.classList.contains('setting-pending')),false);
 assert.doesNotMatch(await page.locator('#current-model').innerText(),/待生效/);
 during=await api('state');
 assert.equal(during.instances.find(i=>i.id===instance.id).conversations.find(c=>c.sessionId===session.sessionId).session.configOptions[1].currentValue,'high');
 await page.waitForFunction(()=>!document.querySelector('#current-effort').classList.contains('setting-pending') && document.querySelector('#current-effort').textContent.includes('低'),null,{timeout:30000});
 await page.reload();
 await page.waitForFunction(()=>document.querySelector('#current-effort').textContent.includes('低'));
 await api(route+'/stop',{});
 await api(route+'/select-session',{sessionId:session.sessionId,connect:true});
 const state=await api('state');
 const saved=state.instances.find(i=>i.id===instance.id).conversations.find(c=>c.sessionId===session.sessionId);
 assert.equal(saved.session.configOptions[1].currentValue,'low');
 assert.deepEqual(errors,[]);
 console.log('PASS browser: CLI/profile/session depth snapshots, inline selection, reload and reconnect');

} finally {if(browser)await browser.close();server.kill();if(server.exitCode===null)await once(server,'exit');await fs.rm(dir,{recursive:true,force:true});}
