import assert from "node:assert/strict";
import { startFox } from "./fox-fixture.mjs";
const { browser, base, close } = await startFox();
async function api(url,data,method=data?'POST':'GET') {const r=await fetch(base+'/api/'+url,{method,headers:{'content-type':'application/json'},body:data?JSON.stringify(data):undefined});const v=await r.json();assert.ok(r.ok,JSON.stringify(v));return v;}
try {
 await api('settings',{tools:{kiro:{reasoningEffort:'high'}}},'PATCH');
 const {instance}=await api('instances',{provider:'kiro',name:'Depth Test',simulation:true});
 const route='instances/'+instance.id, session=await api(route+'/sessions',{});
 assert.equal(session.session.configOptions[1].currentValue,'high');
 await api('settings',{tools:{kiro:{reasoningEffort:'low'}}},'PATCH');
 await api(route,{settings:{reasoningEffort:'low'}},'PATCH');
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
    rate.textContent = '0.08×';
    const original = buttons.map(button => button.innerHTML);
    const measure = async values => {
      buttons.forEach((button, i) => { button.textContent = values[i]; });
      await Promise.resolve();
      return buttons.map(button => [button.offsetWidth, getComputedStyle(button).maskImage !== 'none']);
    };
    const example = await measure(['Claude Code Local', 'Sonnet 5.6', 'auto']);
    const long = await measure(buttons.map(() => '长'.repeat(40)));
    const fade = getComputedStyle(buttons[1]).maskImage;
    const rateBox = rate.getBoundingClientRect();
    const rateGap = rateBox.left - buttons[1].getBoundingClientRect().right;
    const rateVisible = rateBox.width > 0 && rateGap >= 0
      && rateBox.right <= rate.parentElement.getBoundingClientRect().right && getComputedStyle(rate).maskImage === 'none';
    rate.textContent = '价格未知';
    await Promise.resolve();
    const rateFades = rate.getBoundingClientRect().width === rateBox.width
      && getComputedStyle(rate).maskImage !== 'none';
    rate.textContent = '0.08×';
    await Promise.resolve();
    const rateRestored = getComputedStyle(rate).maskImage === 'none' && rate.scrollWidth === rate.clientWidth;
    rate.textContent = '';
    const emptyWidth = rate.offsetWidth;
    const effortGap = document.getElementById('current-effort').getBoundingClientRect().left
      - buttons[1].getBoundingClientRect().right;
    const short = await measure(['本地', 'Sonnet', '持久']);
    const shortGap = document.getElementById('current-effort').getBoundingClientRect().left
      - buttons[1].getBoundingClientRect().right;
    buttons.forEach((button, i) => { button.innerHTML = original[i]; });
    rate.textContent = originalRate;
    return { rateFades, rateRestored, fade, shortGap, rateGap, long, example, short, rateVisible, emptyWidth, effortGap, accountFont: parseFloat(getComputedStyle(buttons[0]).fontSize) };
  });
  assert.equal(labels.rateFades && labels.rateRestored, true);
  assert.match(labels.fade, /rgba\(0, 0, 0, 0\)\)$/);
  assert.ok(labels.rateVisible);
  assert.equal(labels.emptyWidth, 0);
  assert.ok(labels.effortGap >= 3 && labels.effortGap < labels.shortGap);
  assert.equal(labels.rateGap, labels.effortGap);
  [10, 8, 2.5].forEach((cap, i) => assert.ok(Math.abs(labels.long[i][0] - cap * labels.accountFont) <= 1, JSON.stringify(labels)));
  assert.deepEqual(labels.example.map(([, faded]) => faded), [false, false, false], 'everyday names show in full');
  labels.short.forEach(([width, faded], i) => {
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
 // Speed is a session choice: it starts at standard and never reaches the profile template.
 assert.equal((await page.locator('#current-speed').innerText()).trim(),'正');
 const fontSize = selector => page.locator(selector).evaluate(el => getComputedStyle(el).fontSize);
 assert.equal(await fontSize('#speed-label'), await fontSize('#model-rate'));
 const color = selector => page.locator(selector).evaluate(el => getComputedStyle(el).color);
 assert.equal(await color('#speed-label'), await color('.usage-status'));
 assert.notEqual(await color('#speed-label'), await color('#effort-label'));
 await page.locator('#current-speed').click();
 if (process.env.SPEED_SHOT) await page.screenshot({path:process.env.SPEED_SHOT});
 await page.locator('[data-speed="fast"]').click();
 await page.waitForFunction(()=>document.querySelector('#speed-label').textContent==='快' && !document.querySelector('#current-speed').disabled);
 assert.equal(await color('#speed-label'), await color('#effort-label'));
 assert.equal(await fontSize('#speed-label'), await fontSize('#model-rate'));
 const second=await api(route+'/sessions',{});
 assert.equal(second.session.configOptions.find(o=>o.id==='speed').currentValue,'standard');
 await api(route+'/select-session',{sessionId:session.sessionId});
 await page.reload();
 await page.waitForFunction(()=>document.querySelector('#speed-label').textContent==='快');
 // Changes during a running reply take effect only after it completes.
 await page.locator('#prompt-input').fill('测试回复期间切换');
 await page.locator('#prompt-input').press('Enter');
 await page.locator('#cancel-reply').waitFor({state:'visible'});
 await page.locator('#current-effort').click();
 await page.locator('[data-depth="high"]').click();
 await page.waitForFunction(()=>document.querySelector('#current-effort').classList.contains('setting-pending'));
 await page.locator('#current-speed').click();
 await page.locator('[data-speed="standard"]').click();
 await page.waitForFunction(()=>document.querySelector('#current-speed').classList.contains('setting-pending'));
 assert.equal(await page.locator('#current-model').evaluate(el=>el.classList.contains('setting-pending')),false);
 assert.doesNotMatch(await page.locator('#current-model').innerText(),/待生效/);
 let during=await api('state');
 assert.equal(during.instances.find(i=>i.id===instance.id).conversations.find(c=>c.sessionId===session.sessionId).session.configOptions[1].currentValue,'low');
 await page.waitForFunction(()=>!document.querySelector('#current-effort').classList.contains('setting-pending') && document.querySelector('#current-effort').textContent.includes('高'),null,{timeout:60000});
 await page.waitForFunction(()=>document.querySelector('#speed-label').textContent==='正' && !document.querySelector('#current-speed').classList.contains('setting-pending'));
 // Compaction follows the same rule and persists the new session setting.
 await page.locator('#context-usage').click();
 await page.locator('#compact-elapsed').waitFor({state:'visible'});
 await page.locator('.session-tab .tab-dot[data-state="running"]').waitFor({state:'visible'});
 await page.locator('#current-effort').click();
 await page.locator('[data-depth="low"]').click();
 await page.waitForFunction(()=>document.querySelector('#current-effort').classList.contains('setting-pending'));
 assert.equal(await page.locator('#current-model').evaluate(el=>el.classList.contains('setting-pending')),false);
 assert.doesNotMatch(await page.locator('#current-model').innerText(),/待生效/);
 during=await api('state');
 assert.equal(during.instances.find(i=>i.id===instance.id).conversations.find(c=>c.sessionId===session.sessionId).session.configOptions[1].currentValue,'high');
 await page.waitForFunction(()=>!document.querySelector('#current-effort').classList.contains('setting-pending') && document.querySelector('#current-effort').textContent.includes('低'),null,{timeout:30000});
 await page.waitForFunction(()=>!document.querySelector('.session-tab .tab-dot[data-state="running"]'));
 await page.reload();
 await page.waitForFunction(()=>document.querySelector('#current-effort').textContent.includes('低'));
 await api(route+'/stop',{});
 await api(route+'/select-session',{sessionId:session.sessionId,connect:true});
 const state=await api('state');
 const saved=state.instances.find(i=>i.id===instance.id).conversations.find(c=>c.sessionId===session.sessionId);
 assert.equal(saved.session.configOptions[1].currentValue,'low');
 assert.deepEqual(errors,[]);
 console.log('PASS browser: CLI/profile/session depth snapshots, inline selection, reload and reconnect');

} finally { await close(); }
