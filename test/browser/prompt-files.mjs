import { createHash } from 'node:crypto';
import { acquireBrowser } from './fox-fixture.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'fox-file-ui-'));
let base;
const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,FOX_DATA_DIR:dir,PORT:'0',HOST:'127.0.0.1'},stdio:['ignore','pipe','pipe']});
let lease;
async function api(url,data,method=data?'POST':'GET') {const r=await fetch(base+'/api/'+url,{method,headers:{'content-type':'application/json'},body:data?JSON.stringify(data):undefined});const v=await r.json();assert.ok(r.ok,JSON.stringify(v));return v;}
try {
 const [ready] = await once(server.stdout, 'data');
 base = 'http://127.0.0.1:' + String(ready).match(/FOX_READY:(\d+)/)[1];
 const {instance}=await api('instances',{provider:'codex',name:'File Test',codexPath:path.resolve('test/fixtures/codex.mjs')});
 const route='instances/'+instance.id, session=await api(route+'/sessions',{});
 await fs.mkdir(path.join(session.session.cwd,'nested'));await fs.writeFile(path.join(session.session.cwd,'nested','example.txt'),'local file body');
 lease = await acquireBrowser();
 const page=await lease.browser.newPage({viewport:{width:1200,height:900}}), errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base);
 await page.waitForFunction(() => document.querySelector('#status-chip').textContent.includes('已连接'));
 await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
 await page.evaluate(async () => {
   const { foldOutput } = await import('/ui/markdown.js');
   const box = document.createElement('div');
   box.id = 'copy-fold';
   box.className = 'messages';
   box.style.cssText = 'position:fixed;top:300px;left:200px;width:500px;height:150px;z-index:99999;display:block';
   box.innerHTML = '<h2>九、云机注意事项</h2><p>' + '隐藏正文'.repeat(110) + '</p>';
   document.body.append(box);
   foldOutput(box, 0);
 });
 for (const quiet of [false, 'fold', 'hide']) {
   if (quiet) await page.click('#quiet-toggle');
   const hint = await page.locator('#copy-fold .output-expand-hint').boundingBox();
   const title = await page.locator('#copy-fold .output-fold-label').boundingBox();
   for (const start of [title, hint]) {
     await page.evaluate(() => getSelection().removeAllRanges());
     await page.mouse.move(start.x + (start === hint ? 7 : 1), start.y + start.height / 2);
     await page.mouse.down();
     await page.mouse.move(hint.x + hint.width - 1, hint.y + hint.height / 2, {steps: 12});
     await page.mouse.up();
     assert.match(await page.evaluate(() => getSelection().toString()), /展开/);
     await page.keyboard.press('Control+c');
     const copied = await page.evaluate(() => navigator.clipboard.readText());
     assert.equal(copied.trim().replace(/\n+/g, "\n"), (start === title ? '九、云机注意事项\n' : '') + '隐藏正文'.repeat(110));
     assert.equal(await page.locator('#copy-fold details').evaluate(el => el.open), false);
   }
   const result = await page.evaluate(() => {
     const box = document.createElement('div');
     box.className = 'messages';
     box.innerHTML = 'outside A<details class="output-fold"><summary>reply<span class="output-expand-hint">展开</span></summary><p>body</p></details><details class="tool-card"><summary>tool</summary><pre>inside</pre></details><details open class="thought-card"><summary>thought</summary><p>manual</p></details>B outside';
     document.body.append(box);
     const selection = getSelection();
     selection.setBaseAndExtent(box.firstChild, 8, box.lastChild, 1);
     const data = new DataTransfer();
     const native = box.dispatchEvent(new ClipboardEvent('copy', {clipboardData:data, bubbles:true, cancelable:true}));
     const text = native ? selection.toString() : data.getData('text/plain');
     const open = box.querySelector('details').open;
     selection.removeAllRanges();
     box.remove();
     return {text, open};
   });
   assert.equal(result.open, false);
   assert.equal(result.text.includes('inside'), !quiet);
   assert.match(result.text, /^A.*reply.*body.*B$/s);
   assert.doesNotMatch(result.text, /展开/);
   assert.equal(result.text.includes('tool'), !quiet);
   assert.equal(result.text.includes("manual"), quiet !== "hide");
 }
 await page.locator("#copy-fold .output-expand-hint").click();
 assert.equal(await page.locator("#copy-fold details").evaluate(el => el.open), true);
 await page.locator("#copy-fold").evaluate(el => el.remove());
 for (const icon of ['bell', 'bell-minus', 'bell-off']) {
   await page.click('#quiet-toggle');
   await page.mouse.move(600, 450);
   await page.waitForFunction(lit => {
     const color = id => getComputedStyle(document.querySelector(id)).color;
     return (color('#quiet-toggle') !== color('#account-open')) === lit;
   }, icon === 'bell', {timeout: 5000});
   if (process.env.FOX_SCREENSHOT_DIR) await page.screenshot({path: path.join(process.env.FOX_SCREENSHOT_DIR, icon + '.png'), clip: {x: 900, y: 0, width: 300, height: 50}});
   assert.equal(await page.locator('#quiet-toggle use').getAttribute('href'), '/icons.svg#' + icon);
 }
 await page.reload();
 await page.waitForFunction(() => document.querySelector('#status-chip').textContent.includes('已连接'));
 assert.equal(await page.locator('#quiet-toggle use').getAttribute('href'), '/icons.svg#bell-off', 'hiding steps survives a reload');
 await page.click('#quiet-toggle');
 assert.equal(await page.locator('#auto-resize').count(),0);
 const input=page.locator('#prompt-input');await input.fill('before  after');await input.evaluate(el=>el.setSelectionRange(7,7));
 assert.equal(await page.locator('.prompt-attach').count(),0);
 const uploadedFile = name => page.waitForResponse(response => response.url().includes('/files?') && response.request().method() === 'POST' && response.request().postDataJSON()?.name === name && response.request().postDataJSON()?.data).then(response => response.json());
 const originals = path.join(dir,'Downloads with spaces 原件');
 await fs.mkdir(originals);
 const source = name => path.join(originals, name);
 const originalToken = name => `⟦路径:${encodeURIComponent(source(name))}⟧`;
 await fs.writeFile(source('note.md'),'file contents');
 await fs.writeFile(source('drop.txt'),'dropped body');
 const uploads = [];
 const trackOriginals = request => { if(request.method()==='POST' && request.url().includes('/files?')) uploads.push(request.postDataJSON()); };
 page.on('request',trackOriginals);
 await input.evaluate(el=>{
   const data=new DataTransfer();
   data.items.add(new File(['no original'],'missing.txt',{type:'text/plain'}));
   el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
 });
 await page.locator('#toast').filter({hasText:'无法获取原件路径'}).waitFor();
 assert.equal(await input.evaluate(el=>el.value),'before  after');
 await page.evaluate(dir=>{window.foxDesktop={pathForFile:file=>dir+'/'+file.name};},originals);
 const noteToken = originalToken('note.md');
 await input.evaluate(el=>{const data=new DataTransfer();data.items.add(new File(['file contents'],'note.md',{type:'text/markdown'}));el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));});
 await page.waitForFunction(token=>document.querySelector('#prompt-input').value===`before ${token} after`, noteToken);
 assert.equal(await input.evaluate(el=>el.selectionStart),7+noteToken.length);
 for(const text of ['@exam','mail@example.com','line\n@exam']) {await input.evaluate((el,text)=>{el.value='';el.focus();el.setSelectionRange(0,0);const data=new DataTransfer();data.setData('text/plain',text);el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));},text);await page.waitForTimeout(200);assert.equal(await page.locator('.file-search').evaluate(el=>el.classList.contains('hidden')),true);assert.equal(await input.evaluate(el=>el.value),text);}
 await input.fill('read @exam');await page.locator('.file-search button').waitFor();await input.press('Enter');
 const workspaceToken = `⟦路径:${encodeURIComponent(path.join(session.session.cwd,'nested','example.txt'))}⟧`;
 await page.waitForFunction(token=>document.querySelector('#prompt-input').value==='read '+token,workspaceToken);
 assert.equal(await page.locator('.file-search').evaluate(el=>el.classList.contains('hidden')),true);
 await input.fill('drop ');
 const dropToken = originalToken('drop.txt');
 await input.evaluate(el=>{const data=new DataTransfer();data.items.add(new File(['dropped body'],'drop.txt',{type:'text/plain'}));el.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));});

 await page.waitForFunction(token=>document.querySelector('#prompt-input').value===`drop ${token}`, dropToken);
 await input.fill('');
 await input.evaluate(el=>{
   const data=new DataTransfer();
   data.items.add(new File(['image bytes'],'drop.png',{type:'image/png'}));
   el.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));
 });
 assert.equal(await input.evaluate(el=>el.value), originalToken('drop.png'));
 assert.deepEqual(uploads,[{path:'nested/example.txt'}]);
 page.off('request',trackOriginals);
 // Directories are path-only chips and never call the upload endpoint.
 const directoryRequests=[];const track=request=>{if(request.method()==='POST' && request.url().includes('/files?'))directoryRequests.push(request.url());};page.on('request',track);
 await input.fill('目录 ');
 await input.evaluate(el=>{
   window.foxDesktop={pathForFile:()=> 'C:\\Projects\\very-long-project-directory-name'};
   const data=new DataTransfer();data.items.add(new File([], 'very-long-project-directory-name'));
   const original=DataTransferItem.prototype.webkitGetAsEntry;DataTransferItem.prototype.webkitGetAsEntry=()=>({isDirectory:true});
   el.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));
   DataTransferItem.prototype.webkitGetAsEntry=original;
 });
 assert.equal(await page.locator('.prompt-file').getAttribute('data-kind'),'folder');
 assert.equal(await page.locator('.prompt-file').getAttribute('title'),'C:\\Projects\\very-long-project-directory-name');
 await page.locator('.prompt-file').hover();await page.waitForTimeout(350);
 assert.equal(await page.locator('.file-preview').evaluate(el=>el.classList.contains('hidden')),true);
 assert.deepEqual(directoryRequests,[]);page.off('request',track);
 await input.press('Backspace');assert.equal(await input.evaluate(el=>el.value),'目录 ');
 // Native large/video files retain the original path, without uploads or copies.
 const nativeRequests=[];const nativeTrack=request=>{if(request.method()==='POST' && request.url().includes('/files?'))nativeRequests.push(request.url());};page.on('request',nativeTrack);
 for(const name of ['large.txt','clip.mp4']) {
   await input.fill('');
   await input.evaluate((el,name)=>{
     window.foxDesktop={pathForFile:()=> '/original/'+name};
     const data=new DataTransfer();data.items.add(new File([new Uint8Array(name.endsWith('.txt') ? 100000 : 1)],name));
     el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
   },name);
   await page.waitForFunction(()=>document.querySelector('#prompt-input').value.startsWith('⟦路径:'));
   assert.equal(await page.locator('.prompt-file').getAttribute('title'),'/original/'+name);
 }
 assert.deepEqual(nativeRequests,[]);page.off('request',nativeTrack);
 await input.fill('');
 const workspaceUploads=[];
 const workspaceTrack=request=>{if(request.method()==='POST' && request.url().includes('/files?')) workspaceUploads.push(request.postDataJSON());};
 page.on('request',workspaceTrack);
 await input.evaluate((el,file)=>{
   window.foxDesktop={pathForFile:()=>file};
   const data=new DataTransfer();data.items.add(new File(['must not upload these bytes'],'example.txt'));
   el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
 },path.join(session.session.cwd,'nested','example.txt'));
 await page.waitForFunction(token=>document.querySelector('#prompt-input').value===token,workspaceToken);
 assert.deepEqual(workspaceUploads,[]);
 page.off('request',workspaceTrack);
 await page.evaluate(()=>delete window.foxDesktop);
 await input.fill(`drop ${dropToken}`);
 const alignment=await page.locator('.prompt-file').evaluate(el=>{const icon=el.querySelector('svg').getBoundingClientRect(),text=el.querySelector('.prompt-file-name').getBoundingClientRect();return {icon:icon.height,text:text.height,offset:Math.abs(icon.y+icon.height/2-text.y-text.height/2)};});
 assert.ok(alignment.icon<=12 && alignment.offset<1,JSON.stringify(alignment));
 // Inline chips remain atomic, mixed with text, including after reload and undo.
 assert.equal(await page.locator('.prompt-file').count(),1);
 await page.locator('.prompt-file svg').hover();await page.locator('.file-preview:not(.hidden)').waitFor();
 assert.match(await page.locator('.file-preview pre').textContent(),/dropped body/);
 assert.equal(await page.locator('.file-preview-path').textContent(),source('drop.txt'));
 await page.mouse.move(0,0);
 await fs.writeFile(source('drop.txt'),'changed body');
 await page.locator('.prompt-file svg').hover();
 await page.locator('.file-preview:not(.hidden) pre').filter({hasText:'changed body'}).waitFor();
 assert.ok((await page.locator('.file-preview small').textContent()).includes(createHash('sha256').update('changed body').digest('hex').slice(0,12)));
 assert.equal(await page.locator('.file-preview-path').evaluate(el=>el.classList.contains('is-overflowing') && getComputedStyle(el).whiteSpace==='nowrap' && el.firstElementChild.getBoundingClientRect().right<=el.getBoundingClientRect().right+1),true);
 const previewBox=await page.locator('.file-preview').boundingBox();assert.ok(previewBox.width<=240 && previewBox.height<280);
 await input.evaluate(el=>el.setSelectionRange(el.value.length,el.value.length));await input.press('Backspace');
 assert.equal(await input.evaluate(el=>el.value),'drop ');assert.equal(await page.locator('.prompt-file').count(),0);
 await input.press('Control+z');assert.equal(await input.evaluate(el=>el.value),`drop ${dropToken}`);
 await input.evaluate(el=>el.setSelectionRange(5,5));await input.press('Delete');assert.equal(await input.evaluate(el=>el.value),'drop ');
 await input.fill(`left ${noteToken} right`);await input.evaluate(el=>el.setSelectionRange(7,9));await input.press('Backspace');
 assert.equal(await input.evaluate(el=>el.value),'left  right');
 await input.fill('/mod');await page.locator('.slash-search:not(.hidden)').waitFor();await input.press('Tab');
 assert.equal(await input.evaluate(el=>el.value),'/model ');
 await input.fill('line one');await input.press('Shift+Enter');await input.press('a');assert.equal(await input.evaluate(el=>el.value),'line one\na');
 await input.fill('');
 const imageRequest = page.waitForRequest(request => request.url().includes('/files?') &&
   request.method() === 'POST' && request.postDataJSON()?.name === 'preview.png' && request.postDataJSON()?.data);
 const imageUpload = uploadedFile('preview.png');
 const originalImage = await input.evaluate(el => {
   const canvas = document.createElement('canvas');
   canvas.width = 2400;
   canvas.height = 1200;
   const dataUrl = canvas.toDataURL('image/png');
   const data = new DataTransfer();
   const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), char => char.charCodeAt(0));
   data.items.add(new File([bytes], 'preview.png', { type: 'image/png' }));
   el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
   return dataUrl.split(',')[1];
 });
 assert.equal((await imageRequest).postDataJSON().data, originalImage);
 const image = await imageUpload;
 await page.waitForFunction(token => document.querySelector('#prompt-input').value === token, image.token);
 await page.locator('.prompt-file svg').hover();
 await page.waitForFunction(() => document.querySelector('.file-preview img')?.naturalWidth === 2400);
 // Native path previews use the same mini-window without uploading or copying.
 const nativeImage=path.join(session.session.cwd,'native-preview.png');
 await fs.writeFile(nativeImage,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64'));
 const previewUploads=[];const previewTrack=request=>{if(request.method()==='POST' && request.url().includes('/files?'))previewUploads.push(request.url());};page.on('request',previewTrack);
 await page.mouse.move(0,0);await input.fill(`⟦路径:${encodeURIComponent(nativeImage)}⟧`);
 await page.locator('.prompt-file svg').hover();await page.locator('.file-preview:not(.hidden) img').waitFor();
 await page.waitForFunction(()=>document.querySelector('.file-preview img')?.naturalWidth>0);
 const nativeText=path.join(session.session.cwd,'native-large.txt');await fs.writeFile(nativeText,('native text preview\n').repeat(5000));
 await page.mouse.move(0,0);await input.fill(`⟦路径:${encodeURIComponent(nativeText)}⟧`);
 await page.locator('.prompt-file svg').hover();await page.locator('.file-preview:not(.hidden) pre').waitFor();
 assert.match(await page.locator('.file-preview pre').textContent(),/native text preview/);
 assert.ok((await page.locator('.file-preview pre').textContent()).length<=1000);
 assert.deepEqual(previewUploads,[]);page.off('request',previewTrack);
 await input.fill(`⟦路径:${encodeURIComponent(path.join(session.session.cwd,'missing.png'))}⟧`);
 await page.locator('.prompt-file svg').hover();await page.waitForTimeout(500);
 assert.equal(await page.locator('.file-preview').evaluate(el=>el.classList.contains('hidden')),true);
 await fs.writeFile(source('special.xyz'),'fallback');
 await input.fill(originalToken('special.xyz'));assert.equal(await page.locator('.prompt-file').getAttribute('data-kind'),'file');
 await page.locator('.prompt-file').hover();await page.waitForTimeout(500);assert.equal(await page.locator('.file-preview').evaluate(el=>el.classList.contains('hidden')),true);
 await input.fill(`请查看 ${noteToken} 和 ${image.token}，还有 ⟦very-long-file-name-for-overflow-verification.ts⟧ 的变更。`);
 await page.screenshot({path:'/tmp/fox-file-chips.png'});
 await page.locator('.prompt-file').first().hover();await page.locator('.file-preview:not(.hidden)').waitFor();
 await page.screenshot({path:'/tmp/fox-file-preview.png'});
 await page.mouse.move(0,0);
 await page.evaluate(()=>document.documentElement.dataset.tone='dark');await page.screenshot({path:'/tmp/fox-file-chips-dark.png'});
 await page.setViewportSize({width:520,height:800});
 assert.ok(await input.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
 await page.setViewportSize({width:1200,height:900});

 await input.fill('persist');
 await input.press('End');
 await input.press('Shift+Enter');
 await page.keyboard.insertText(workspaceToken);
 assert.equal(await input.evaluate(el => el.value), 'persist\n' + workspaceToken);
 await page.waitForTimeout(650);
 await page.reload();
 await page.waitForFunction(token=>document.querySelector('#prompt-input').value==='persist\n'+token,workspaceToken);
 const attachmentOffset = el => {
   const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
   while (walker.nextNode() && !walker.currentNode.textContent.includes('persist')) {}
   const range = new Range();
   range.selectNodeContents(walker.currentNode);
   return el.querySelector('.prompt-file svg').getBoundingClientRect().left - range.getBoundingClientRect().left;
 };
 assert.ok(Math.abs(await input.evaluate(attachmentOffset)) < 1, 'an attachment after a newline aligns with editor text');
 await input.press('Enter');await page.waitForFunction(token=>[...document.querySelectorAll('.message.user')].some(e=>e.textContent.includes('persist') && [...e.querySelectorAll('.prompt-file')].some(chip=>chip.dataset.token===token)),workspaceToken);
 assert.ok(Math.abs(await page.locator('.message.user .message-bubble').last().evaluate(attachmentOffset)) < 1, 'sent attachments align with the message text');
 await page.mouse.move(0,0);await page.locator('.message.user .prompt-file').last().hover();
 await page.locator('.file-preview:not(.hidden) pre').waitFor();
 assert.equal(await page.locator('.file-preview-path').textContent(),path.join(session.session.cwd,'nested','example.txt'));
 assert.deepEqual(errors,[]);
 await page.waitForFunction(()=>document.querySelector('#cancel-reply').classList.contains('hidden'));
 await api(route+'/archive-session',{sessionId:session.sessionId});
 await api(route+'/delete-session',{sessionId:session.sessionId,cleanWorkspace:false});
 assert.equal(await fs.readFile(path.join(session.session.cwd,'nested','example.txt'),'utf8'),'local file body');
 await assert.rejects(fs.stat(path.join(dir,'profiles',instance.id,'attachments',session.sessionId)));
 console.log('PASS browser: attachment insertion at caret, @ search/keyboard selection, reload persistence, send and deletion cleanup');
} finally {await lease?.releaseBrowser();server.kill();if(server.exitCode===null)await once(server,'exit');await fs.rm(dir,{recursive:true,force:true});}
