const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'fox-file-ui-'));
const port=14209, base=`http://127.0.0.1:${port}`;
const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,FOX_DATA_DIR:dir,PORT:String(port),HOST:'127.0.0.1'},stdio:['ignore','pipe','pipe']});
let browser;
async function api(url,data,method=data?'POST':'GET') {const r=await fetch(base+'/api/'+url,{method,headers:{'content-type':'application/json'},body:data?JSON.stringify(data):undefined});const v=await r.json();assert.ok(r.ok,JSON.stringify(v));return v;}
try {
 await once(server.stdout,'data');
 const {instance}=await api('instances',{provider:'codex',name:'File Test',codexPath:path.resolve('test/fixtures/codex.mjs')});
 const route='instances/'+instance.id, session=await api(route+'/sessions',{});
 await fs.mkdir(path.join(session.session.cwd,'nested'));await fs.writeFile(path.join(session.session.cwd,'nested','example.txt'),'local file body');
 browser=await chromium.launch({...(process.env.FOX_CHROMIUM_PATH?{executablePath:process.env.FOX_CHROMIUM_PATH}:{}),headless:true,args:['--no-sandbox']});
 const page=await browser.newPage({viewport:{width:1200,height:900}}), errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base);await page.locator('.instance-item').click();
 const input=page.locator('#prompt-input');await input.fill('before  after');await input.evaluate(el=>el.setSelectionRange(7,7));
 assert.equal(await page.locator('.prompt-attach').count(),0);
 await input.evaluate(el=>{const data=new DataTransfer();data.items.add(new File(['file contents'],'note.md',{type:'text/markdown'}));el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));});
 await page.waitForFunction(()=>document.querySelector('#prompt-input').value==='before ⟦note.md⟧ after');
 for(const text of ['@exam','mail@example.com','line\n@exam']) {await input.fill(text);await page.waitForTimeout(200);assert.equal(await page.locator('.file-search').evaluate(el=>el.classList.contains('hidden')),true);assert.equal(await input.inputValue(),text);}
 await input.fill('read @exam');await page.locator('.file-search button').waitFor();await input.press('Enter');
 await page.waitForFunction(()=>document.querySelector('#prompt-input').value==='read ⟦example.txt⟧');
 assert.equal(await page.locator('.file-search').evaluate(el=>el.classList.contains('hidden')),true);
 await input.fill('drop ');
 await input.evaluate(el=>{const data=new DataTransfer();data.items.add(new File(['dropped body'],'drop.txt',{type:'text/plain'}));el.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));});
 await page.waitForFunction(()=>document.querySelector('#prompt-input').value==='drop ⟦drop.txt⟧');
 await input.fill('persist ⟦example.txt⟧');await page.waitForTimeout(650);await page.reload();
 await page.waitForFunction(()=>document.querySelector('#prompt-input').value==='persist ⟦example.txt⟧');
 await input.press('Enter');await page.waitForFunction(()=>[...document.querySelectorAll('.message.user')].some(e=>e.textContent.includes('persist ⟦example.txt⟧')));
 assert.deepEqual(errors,[]);
 await page.waitForFunction(()=>document.querySelector('#cancel-reply').classList.contains('hidden'));
 await api(route+'/archive-session',{sessionId:session.sessionId});
 await api(route+'/delete-session',{sessionId:session.sessionId,cleanWorkspace:false});
 assert.equal(await fs.readFile(path.join(session.session.cwd,'nested','example.txt'),'utf8'),'local file body');
 await assert.rejects(fs.stat(path.join(dir,'profiles',instance.id,'attachments',session.sessionId)));
 console.log('PASS browser: attachment insertion at caret, @ search/keyboard selection, reload persistence, send and deletion cleanup');
} finally {if(browser)await browser.close();server.kill();if(server.exitCode===null)await once(server,'exit');await fs.rm(dir,{recursive:true,force:true});}
