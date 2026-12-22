const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-history-ui-'));
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: dir, PORT: '14206', HOST: '127.0.0.1' }, stdio: ['ignore','pipe','pipe'] });
let browser;
const api = async (url, body, method = body ? 'POST' : 'GET') => {
 const r = await fetch('http://127.0.0.1:14206/api/'+url,{method,headers:{'content-type':'application/json'},body:body?JSON.stringify(body):undefined}); const data=await r.json();assert.ok(r.ok,JSON.stringify(data));return data;
};
try {
 await once(server.stdout,'data');
 const {instance}=await api('instances',{provider:'codex',name:'Browser Test',codexPath:path.resolve('test/fixtures/codex.mjs')});
 const route='instances/'+instance.id;
 const {sessionId}=await api(route+'/sessions',{});
 await api(route+'/model',{sessionId,value:'model-b'});
 for (let i=0;i<45;i++) await api(route+'/prompt',{sessionId,text:'earlier preview '+i});
 await api(route+'/prompt',{sessionId,text:'saved conversation'});
 await api(route+'/queue',{sessionId,action:'pause'});
 await api(route+'/work-state',{sessionId,value:{draft:'saved draft',autoCompact:true,threshold:73,queue:[{id:'queue1',text:'retained queued task'}]}},'PATCH');
 await api(route+'/archive-session',{sessionId});await api(route+'/stop',{});
 browser=await chromium.launch({...(process.env.FOX_CHROMIUM_PATH ? { executablePath: process.env.FOX_CHROMIUM_PATH } : {}),headless:true,args:['--no-sandbox']});
 const page=await browser.newPage({viewport:{width:1200,height:900}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 const startup = page.waitForResponse(res => res.url().endsWith(route + '/start') && res.ok());
 await page.goto('http://127.0.0.1:14206');
 await startup;
 await api(route+'/stop',{});
 await page.locator('#delete-chat').click();
 await page.locator('[data-preview]').click();
 await page.waitForFunction(()=>document.querySelector('#history-preview-messages').textContent.includes('saved conversation'));
 assert.ok(!(await page.locator('#history-preview-messages').textContent()).includes('earlier preview 0'));
 for (const tone of ['dark', 'light']) {
   await page.evaluate(tone => document.documentElement.dataset.tone = tone, tone);
   const layout = await page.locator('#history-preview-messages').evaluate(box => {
     const rows = [...box.querySelectorAll('.message')];
     return rows.map(row => {
       const bubble = row.querySelector('.message-bubble'), marker = row.firstElementChild;
       const style = getComputedStyle(bubble);
       return { user: row.classList.contains('user'), display: getComputedStyle(row).display, background: style.backgroundColor,
         padding: style.padding, left: bubble.getBoundingClientRect().left,
         markerLeft: marker.getBoundingClientRect().left,
         markerTop: marker.getBoundingClientRect().top - row.getBoundingClientRect().top,
         bubbleTop: bubble.getBoundingClientRect().top - row.getBoundingClientRect().top };
     });
   });
   assert.ok(layout.length > 1);
   for (const row of layout) {
     assert.equal(row.display, 'grid');
     assert.equal(row.background, 'rgba(0, 0, 0, 0)');
     assert.equal(row.padding, '0px');
     assert.ok(row.left > row.markerLeft);
     assert.ok(Math.abs(row.bubbleTop - row.markerTop) <= 6);
     assert.ok(Math.abs(row.left - layout.find(other => other.user === row.user).left) < 1, 'preview messages of one role share the same left alignment');
   }
 }

 // Exercise the same renderer in both transcript hosts, with mixed roles and redraws.
 const folds = await page.evaluate(async () => {
   const { renderTranscriptMessage, enhanceTranscript } = await import('/features/conversation/transcript.js');
   const messages = [
     {role:'user',text:'question'},
     {role:'tool',title:'tool',status:'completed',output:'tool output'},
     {role:'assistant',text:'# Long section\n\n' + 'section contents '.repeat(80)},
     {role:'user',text:'another question'},
     {role:'assistant',text:'```js\n' + 'code line\n'.repeat(12) + '```'}
   ];
   return ['messages', 'history-preview-messages'].map(id => {
     const host = document.createElement('div'); host.className = 'messages';
     document.querySelector('#' + id).append(host);
     const draw = (open = new Set()) => {
       host.innerHTML = messages.map((m,i) => renderTranscriptMessage(m,i+10,{openDetails:open})).join('');
       enhanceTranscript(host,10,open);
     };
     draw();
     const keys = [...host.querySelectorAll('.output-fold')].map(d=>d.dataset.detail);
     const closedBodies = [...host.querySelectorAll('.output-fold-body')].every(b=>getComputedStyle(b).display==='none');
     host.querySelector('.output-fold > summary').click();
     const open = new Set([...host.querySelectorAll('details[open]')].map(d=>d.dataset.detail));
     draw(open);
     const restored = [...host.querySelectorAll('.output-fold')].map(d=>d.open);
     const expandedVisible = getComputedStyle(host.querySelector('.output-fold-body')).display!=='none';
     host.querySelector('.output-fold > summary').click();
     draw(new Set([...host.querySelectorAll('details[open]')].map(d=>d.dataset.detail)));
     const reclosed = getComputedStyle(host.querySelector('.output-fold-body')).display==='none';
     host.remove(); return {keys,closedBodies,restored,expandedVisible,reclosed};
   });
 });
 for (const fold of folds) {
   assert.deepEqual(fold.keys,['section-12-0','code-14-0']);
   assert.ok(fold.closedBodies && fold.expandedVisible && fold.reclosed);
   assert.deepEqual(fold.restored,[true,false]);
 }

 const toolLayout = await page.evaluate(async () => {
   const { renderTranscriptMessage, enhanceTranscript } = await import('/features/conversation/transcript.js');
   const { previewMessages } = await import('/shared/policies/history-preview.js');
   const messages = previewMessages([
     { sessionUpdate: 'tool_call', toolCallId: 'layout', title: '/bin/bash -lc pwd', rawInput: 'pwd' },
     { sessionUpdate: 'tool_call_update', toolCallId: 'layout', status: 'completed', rawOutput: '/workspace/example' }
   ]);
   const host = document.createElement('div'); host.className = 'messages';
   host.innerHTML = messages.map((m, i) => renderTranscriptMessage(m, i)).join('');
   document.querySelector('#history-preview-messages').append(host); enhanceTranscript(host);
   const card = host.querySelector('details'), summary = card.querySelector('summary');
   const icon = summary.querySelector('svg'), iconStyle = getComputedStyle(icon);
   const result = { display: getComputedStyle(summary).display, title: summary.textContent,
     input: card.querySelector('.tool-input').textContent, output: card.querySelector('pre:last-child').textContent,
     bodyHidden: [...card.querySelectorAll('pre')].every(el => getComputedStyle(el).display === 'none'), closed: !card.open, iconRailWidth: icon.getBoundingClientRect().width + parseFloat(iconStyle.marginLeft) + parseFloat(iconStyle.marginRight) };
   summary.click(); result.opened = card.open; host.remove(); return result;
 });
 assert.equal(toolLayout.display, 'flex');
 assert.match(toolLayout.title, /完成/);
 assert.ok(!toolLayout.title.includes('/workspace/example'), 'closed summary never includes tool output');
 assert.ok(toolLayout.bodyHidden, 'closed tool body is hidden');
 assert.equal(toolLayout.input, 'pwd');
 assert.equal(toolLayout.output, '/workspace/example');
 assert.ok(Math.abs(toolLayout.iconRailWidth - 16) < 1);
 assert.ok(toolLayout.closed && toolLayout.opened, 'shared tool disclosure expands on click');
 assert.equal((await api('state')).instances[0].status,'stopped','preview never starts CLI');
 for(let i=0;i<12;i++) {
   if ((await page.locator('#history-preview-messages').textContent()).includes('earlier preview 0')) break;
   await page.locator('#history-preview-messages').evaluate(el=>{el.scrollTop=0;el.dispatchEvent(new Event('scroll'));});
   await page.waitForTimeout(100);
 }
 assert.match(await page.locator('#history-preview-messages').textContent(),/earlier preview 0/);
 await page.locator('#history-preview-close').click();
 await page.locator('[data-resume]').click();
 await page.locator('#history-modal').waitFor({state:'hidden'});
 await page.waitForFunction(()=>document.querySelector('#prompt-input').value==='saved draft');
 assert.match(await page.locator('#current-model').textContent(),/model-b|Model B/i);
 assert.equal(await page.locator('#compact-threshold-display').getAttribute('aria-pressed'),'true');
 assert.equal(await page.locator('#compact-threshold-display').textContent(),'80%');
 assert.match(await page.locator('#messages').textContent(),/saved conversation/);
 await page.locator('.session-tab.active .tab-label').dblclick();
 await page.locator('.session-title-input').fill('renamed session');
 await page.locator('.session-title-input').press('Enter');
 await page.waitForFunction(()=>document.querySelector('.session-tab.active .tab-label').textContent==='renamed session');
 assert.equal((await api('state')).instances[0].conversations[0].title,'renamed session');
 await page.locator('.session-tab.active .tab-label').dblclick();
 await page.locator('.session-title-input').fill('cancel rename');
 await page.locator('.session-title-input').press('Escape');
 assert.equal(await page.locator('.session-tab.active .tab-label').textContent(),'renamed session');
 assert.equal((await api('state')).instances[0].status,'stopped','history restore itself stays offline');
 await page.locator('.queue-cancel').click();
 await page.waitForFunction(async sessionId => {
   const { instances } = await (await fetch('/api/state')).json();
   return !instances[0].conversations.find(entry => entry.sessionId === sessionId)?.workState?.queue?.length;
 }, sessionId);
 const replied = page.waitForResponse(res => res.url().endsWith(route + '/prompt') && res.ok());
 await page.locator('#prompt-input').fill('continue offline history');await page.locator('#prompt-input').press('Enter');
 await page.waitForFunction(()=>document.querySelector('#messages').textContent.includes('continue offline history'));
 await replied;
 await page.waitForFunction(()=>document.querySelector('#cancel-reply').classList.contains('hidden'));
 assert.equal((await api('state')).instances[0].sessionId,sessionId);
 await page.locator('.session-tab.active').click({ button: 'right' });await page.locator('#session-tab-menu [data-action=close]').click();await page.waitForFunction(()=>document.querySelectorAll('.session-tab').length===0);
 assert.match(await page.locator('#toast').textContent(),/已关闭|撤销/);
 await page.locator('#toast button').click();await page.waitForFunction(()=>document.querySelectorAll('.session-tab').length===1);
 await page.locator('.session-tab.active').click({ button: 'right' });await page.locator('#session-tab-menu [data-action=close]').click();await page.waitForFunction(()=>document.querySelectorAll('.session-tab').length===0);
 await page.locator('#delete-chat').click();await page.locator('[data-keep]').check();
 await page.waitForTimeout(150);assert.equal((await api(route+'/history')).sessions[0].keep,true);
 await page.locator('[data-keep]').uncheck();
 await page.locator('[data-delete]').click();await page.locator('#cleanup-workspace').uncheck();await page.locator('#delete-session-confirm').click();
 await page.locator('#delete-session-modal').waitFor({state:'hidden'});assert.equal((await api(route+'/history')).sessions.length,0);
 await page.locator('#history-close').click();
 const beforeClear = await api(route+'/sessions',{});
 await api(route+'/prompt',{sessionId:beforeClear.sessionId,text:'conversation before clear'});
 await page.reload()
 await page.waitForFunction(()=>document.querySelector('#messages').textContent.includes('conversation before clear'));
 await page.locator('#prompt-input').fill('/clear');await page.locator('#prompt-input').press('Escape');await page.locator('#prompt-input').press('Enter');
 await page.waitForFunction(()=>!document.querySelector('#messages').textContent.includes('conversation before clear') && document.activeElement===document.querySelector('#prompt-input'));
 const afterClear=(await api('state')).instances[0];
 assert.notEqual(afterClear.sessionId,beforeClear.sessionId);
 assert.equal(afterClear.conversations.length,1);
 assert.equal(afterClear.conversations[0].cwd,beforeClear.session.cwd);
 assert.ok(!(await api(route+'/history')).sessions.some(entry=>entry.sessionId===beforeClear.sessionId));
 assert.equal(await page.locator('#prompt-input').evaluate(el => el.value),'');
 await page.locator('#runtime-open').click();
 await page.locator('[data-settings-tab=storage]').click();
 await page.locator('#history-retention-enabled').check();await page.locator('.app-confirm [data-confirm]').click();
 await page.waitForFunction(()=>!document.querySelector('#history-retention-enabled').disabled);
 await page.locator('#history-retention-days').fill('7');await page.locator('#history-retention-days').press('Tab');await page.locator('.app-confirm [data-confirm]').click();
 await page.waitForFunction(()=>!document.querySelector('#history-retention-days').disabled);
 assert.deepEqual((await api('settings')).settings.historyRetention,{enabled:true,days:7});
 assert.deepEqual(errors,[]);
 if (process.env.FOX_UI_SCREENSHOT) await page.screenshot({path:process.env.FOX_UI_SCREENSHOT});
 console.log('PASS browser: paginated offline preview, rename/save/cancel, offline restore, original settings/draft/messages, auto-connect, archive undo, history keep/delete and retention');
} finally { await browser?.close();if (server.exitCode === null && server.signalCode === null) { server.kill(); await once(server,'exit'); }await fs.rm(dir,{recursive:true,force:true,maxRetries:5}); }
