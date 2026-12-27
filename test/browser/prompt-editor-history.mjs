import { readPublicAsset } from './fixture-files.mjs';
import assert from 'node:assert/strict';
import { acquireBrowser } from './fox-fixture.mjs';
const { browser, releaseBrowser } = await acquireBrowser();
try {
 const page=await browser.newPage();
 await page.route('http://fox.test/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  return route.fulfill(path==='/' ? {contentType:'text/html',body:'<textarea id="prompt-input"></textarea>'} : {contentType:'text/javascript',body:await readPublicAsset(path)});
 });
 await page.goto('http://fox.test/');
 await page.evaluate(async()=>{const {initPromptEditor}=await import('/features/composer/prompt-editor.js');initPromptEditor();});
 // Use the production editor styles to verify fractional line heights grow naturally.
 await page.addStyleTag({content:(await readPublicAsset('/ui/foundation.css')).toString() + (await readPublicAsset('/ui/transcript.css')).toString() + (await readPublicAsset('/ui/composer.css')).toString() + (await readPublicAsset('/ui/attachments.css')).toString()});
 await page.evaluate(html=>{
   document.documentElement.style.setProperty('--font-size-12','12px');
   document.documentElement.style.setProperty('--sans','Arial, sans-serif');
   document.documentElement.style.setProperty('--mono','monospace');
   for(const n of [8,12])document.documentElement.style.setProperty('--space-'+n,n+'px');
   const host=new DOMParser().parseFromString(html,'text/html').querySelector('.composer');
   host.style.width='360px';
   const e=document.querySelector('#prompt-input');
   host.querySelector('#prompt-input').replaceWith(e);document.body.append(host);
 },(await readPublicAsset('/index.html')).toString());
 for(const selector of ['.composer-input > .user-marker','#account-select','#model-label','#context-usage','#session-tools-count']){
   assert.equal(await page.locator(selector).evaluate(el=>getComputedStyle(el).userSelect),'none',selector);
 }
 const heights=[];
 for(const lines of [0,1,2,3,4,5,6,12,2]) {
   const metrics=await page.evaluate(async lines=>{
     const e=document.querySelector('#prompt-input');e.value=Array(lines).fill('输入文字').join('\n');
     e.dispatchEvent(new InputEvent('input',{bubbles:true}));
     await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
     const editor=e.getBoundingClientRect(),marker=document.querySelector('.composer-input > .user-marker').getBoundingClientRect();
     const toolbar=document.querySelector('.composer-bottom').getBoundingClientRect();
     if(Math.abs(marker.top-editor.top)>0.1)throw Error('prompt marker must align with the first line');
     if(toolbar.top<editor.bottom+7.9)throw Error('toolbar must sit below the editor with an 8px gap');
     return {height:e.getBoundingClientRect().height,client:e.clientHeight,scroll:e.scrollHeight,overflow:getComputedStyle(e).overflowY};
   },lines);
   const expectedHeight=Math.max(2,Math.min(lines,5))*12*1.85;
   assert.ok(Math.abs(metrics.height-expectedHeight)<0.1,`${lines} lines must stay within the two-to-five-line height range`);
   if(lines<5) {assert.equal(metrics.overflow,'hidden');assert.equal(metrics.scroll,metrics.client);}
   else if(lines===5) {assert.equal(metrics.scroll,metrics.client,'five lines fit without scrolling');}
   else {assert.equal(metrics.overflow,'auto');assert.ok(metrics.scroll>metrics.client,'content beyond five lines must scroll');}
   heights.push(metrics.height);
 }
 assert.equal(heights[0],heights[2],'empty and two-line drafts use the same minimum height');
 assert.ok(heights[3]>heights[2],'third line expands the editor');
 assert.equal(heights[5],heights[6],'sixth line stays at the five-line height cap');
 assert.equal(heights.at(-1),heights[2],'deleting lines shrinks the editor');
 // Exercise the actual draft synchronization before typing, as on session switches.
 await page.evaluate(async()=>{
   const {createChatStorage}=await import('/features/composer/chat-storage.js');
   const storage=createChatStorage({selected:()=>({id:'profile',sessionId:'session'}),getQueueEditor:()=>null,
     resources:{records:new Map(),set(){},flush(){}}});
   storage.syncDraft();
   const e=document.querySelector('#prompt-input'); e.value='';e.focus();e.setSelectionRange(0);
 });
 for(let line=1;line<=8;line++) {
   if(line>1)await page.keyboard.press('Enter');
   await page.keyboard.type('typing');
   const metrics=await page.evaluate(()=>{
     const e=document.querySelector('#prompt-input'),range=getSelection().getRangeAt(0);
     const box=e.getBoundingClientRect(),caret=range.getBoundingClientRect();
     return {height:box.height,top:box.top,bottom:box.bottom,caretTop:caret.top,caretBottom:caret.bottom};
   });
   assert.ok(Math.abs(metrics.height-Math.max(2,Math.min(line,5))*12*1.85)<0.1,'typing must resize immediately after draft synchronization');
   assert.ok(metrics.caretTop>=metrics.top-1 && metrics.caretBottom<=metrics.bottom+1,'typing caret must remain visible');
 }
 await page.keyboard.press('Control+a');await page.keyboard.press('Backspace');
 assert.ok(Math.abs(await page.locator('#prompt-input').evaluate(e=>e.getBoundingClientRect().height)-44.4)<0.1,'clearing typed text must immediately shrink to two lines');
 const state=()=>page.evaluate(()=>{const e=document.querySelector('#prompt-input');return [e.value,e.selectionStart,e.selectionEnd];});
 const select=(text,start,end=start)=>page.evaluate(({text,start,end})=>{const e=document.querySelector('#prompt-input');if(text!==null)e.value=text;e.focus();e.setSelectionRange(start,end);},{text,start,end});
 await select('【后台执行：任务】后文',6,9);
 await page.keyboard.press('Control+x');
 assert.deepEqual(await state(),['【后台执行：】后文',6,6]);
 await page.keyboard.press('Control+v');
 assert.equal((await state())[0],'【后台执行：任务】后文');
 await select('前后',1);
 await page.evaluate(()=>{
   const e=document.querySelector('#prompt-input');
   e.setRangeText('⟦上传中:1⟧',1,1);
   e.settleAttachment('⟦上传中:1⟧','⟦image.png⟧');
   e.dispatchEvent(new Event('input',{bubbles:true}));
 });
 await page.keyboard.type('X');
 assert.equal((await state())[0],'前⟦image.png⟧X后');
 // Native trailing caret placeholders must never become persisted newlines.
 for (const text of ['', 'typing', 'line\n', 'line\n\n', '⟦example.txt⟧']) {
   await select(text,text.length);
   await page.evaluate(()=>{
     const e=document.querySelector('#prompt-input');
     e.querySelector('[data-editor-end]')?.remove();
     e.append(document.createElement('br'));
     const range=document.createRange();range.selectNodeContents(e);range.collapse(false);
     getSelection().removeAllRanges();getSelection().addRange(range);
     e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'deleteContentBackward'}));
   });
   assert.deepEqual(await state(),[text,text.length,text.length]);
 }
 // Clipboard whitespace is intentional, and attachment insertion must preserve it.
 await select('draft',5);
 await page.evaluate(()=>{
   const e=document.querySelector('#prompt-input'),data=new DataTransfer();
   data.setData('text/plain',' pasted\n\n');
   e.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));
 });
 assert.equal((await state())[0],'draft pasted\n\n');
 await page.evaluate(()=>{
   const e=document.querySelector('#prompt-input');e.setRangeText('⟦example.txt⟧');
   e.dispatchEvent(new InputEvent('input',{bubbles:true}));
 });
 assert.equal((await state())[0],'draft pasted\n\n⟦example.txt⟧');
 // Undo insertion in the middle returns to its original position; redo restores its end.
 await select('abcdef',2);await page.keyboard.type('X');await page.keyboard.press('Control+z');
 assert.deepEqual(await state(),['abcdef',2,2]);
 await page.keyboard.press('Control+Shift+z');assert.deepEqual(await state(),['abXcdef',3,3]);
 // Repeated app refreshes must not recreate editable DOM or reset its selection.
 await select('abcdef',3);
 await page.evaluate(()=>{const e=document.querySelector('#prompt-input');const node=e.firstChild;for(let i=0;i<20;i++){e.disabled=false;e.value=e.value;}if(e.firstChild!==node)throw Error('unchanged editor was rebuilt');});
 assert.deepEqual(await state(),['abcdef',3,3]);
 // Replacement restores the original selected text.
 await select('abcdef',1,4);await page.keyboard.type('Z');await page.keyboard.press('Control+z');
 assert.deepEqual(await state(),['abcdef',1,4]);
 // Deletion and an atomic file chip preserve the pre-edit selection.
 const token='⟦example.txt⟧';await select('a'+token+'b',1+token.length);
 await page.keyboard.press('Backspace');assert.deepEqual(await state(),['ab',1,1]);
 await page.keyboard.press('Control+z');assert.deepEqual(await state(),['a'+token+'b',1+token.length,1+token.length]);
 // A line starting with a chip has a real insertion point before it.
 for(const prefix of ['', 'abc', 'abc\n']) {
   await select(prefix+'\n'+token,0);
   const box=await page.locator('#prompt-input .prompt-file').boundingBox();
   await page.mouse.click(box.x-1,box.y+box.height/2);
   assert.deepEqual(await state(),[prefix+'\n'+token,prefix.length+1,prefix.length+1]);
   await page.keyboard.press('Backspace');
   assert.deepEqual(await state(),[prefix+token,prefix.length,prefix.length]);
   await page.keyboard.press('Control+z');
   assert.deepEqual(await state(),[prefix+'\n'+token,prefix.length+1,prefix.length+1]);
   await select(null,prefix.length);
   await page.keyboard.press('Delete');
   assert.deepEqual(await state(),[prefix+token,prefix.length,prefix.length]);
 }
 await select('\n'+token,1);
 await page.keyboard.type('abc');
 assert.deepEqual(await state(),['\nabc'+token,4,4]);
 await select(null,2);
 await page.keyboard.type('X');
 assert.deepEqual(await state(),['\naXbc'+token,3,3]);
 for(const task of ['【后台执行：】','【后台执行：测试】']) {
   await select(task,0);
   const box=await page.locator('#prompt-input .bg-task-close').boundingBox();
   await page.mouse.click(box.x+box.width+30,box.y+box.height/2);
   assert.deepEqual(await state(),[task,task.length,task.length]);
   const shell=await page.locator('#prompt-input .bg-task-close').elementHandle();
   await page.keyboard.type('abc');
   assert.deepEqual(await state(),[task+'abc',task.length+3,task.length+3]);
   assert.ok(await shell.evaluate(node=>node.isConnected),'typing preserves the task DOM');
 }
 // Programmatic insertions (paste, attachments, slash commands) use the same history.
 await select('abcdef',2,4);
 await page.evaluate(()=>{const e=document.querySelector('#prompt-input');e.setRangeText('hello');e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste'}));});
 await page.keyboard.press('Control+z');assert.deepEqual(await state(),['abcdef',2,4]);
 await page.keyboard.press('Control+y');assert.deepEqual(await state(),['abhelloef',7,7]);
 // A new edit after undo discards the redo branch.
 await page.keyboard.press('Control+z');await page.keyboard.type('!');await page.keyboard.press('Control+y');
 assert.deepEqual(await state(),['ab!ef',3,3]);
 // IME commits without a trailing input event must survive repeated undo/redo.
 await select('draft',5);
 await page.evaluate(()=>{
   const e=document.querySelector('#prompt-input');
   e.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
   e.setRangeText('最后输入');
   e.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
   e.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'最后输入'}));
 });
 for(let i=0;i<3;i++) {
   await page.keyboard.press('Control+z');assert.equal((await state())[0],'draft');
   await page.keyboard.press('Control+y');assert.equal((await state())[0],'draft最后输入');
 }
 // Save edits still pending in the DOM before navigating away from them.
 await select('draft',5);
 await page.evaluate(()=>document.querySelector('#prompt-input').setRangeText('pending'));
 await page.keyboard.press('Control+z');assert.equal((await state())[0],'draft');
 await page.keyboard.press('Control+y');assert.equal((await state())[0],'draftpending');
 // Finish an upload while Chromium is composing Chinese next to its placeholder.
 const pending='⟦上传中:12345678:image.png⟧', ready='⟦image.png⟧';
 await page.evaluate(async draft=>{
   const {createChatStorage}=await import('/features/composer/chat-storage.js');
   const input=document.querySelector('#prompt-input');
   const records=new Map([['p:s',{draft}]]);
   const storage=createChatStorage({selected:()=>({id:'p',sessionId:'s'}),resources:{
     records,set:(key,patch)=>Object.assign(records.get(key),patch)
   }});
   storage.syncDraft();
   input.addEventListener('input',storage.saveDraft);
   input.addEventListener('compositionend',storage.saveDraft);
   window.imeTest={storage,records};
 },pending);
 await select(null,pending.length);
 await page.addStyleTag({content:(await readPublicAsset("/ui/composer.css")).toString()+(await readPublicAsset("/ui/attachments.css")).toString()});
 const cdp=await page.context().newCDPSession(page);
 await cdp.send('Input.imeSetComposition',{text:'yu',selectionStart:2,selectionEnd:2});
 assert.deepEqual(await page.evaluate(([from,to])=>{
   const input=document.querySelector('#prompt-input');
   window.imeTest.storage.replaceAttachment(from,to);
   return [input.composing,input.value,window.imeTest.records.get('p:s').draft];
 },[pending,ready]),[true,ready+'yu',ready]);
 await cdp.send('Input.insertText',{text:'宇'});
 assert.deepEqual(await state(),[ready+'宇',ready.length+1,ready.length+1]);
 assert.equal(await page.evaluate(()=>window.imeTest.records.get('p:s').draft),ready+'宇');
 await page.keyboard.press('Control+z');
 assert.equal((await state())[0],ready);
 await page.keyboard.press('Control+y');
 assert.equal((await state())[0],ready+'宇');
 // Main and queue editors share the CSS registry, never each other's ranges.
 // Selecting across the task icon copies the words, never the brackets behind it.
 const copied=()=>page.evaluate(()=>{const data=new DataTransfer();document.querySelector('#prompt-input').dispatchEvent(new ClipboardEvent('copy',{bubbles:true,cancelable:true,clipboardData:data}));return [data.getData('text/plain'),data.getData('application/x-fox-prompt')];});
 await select('【后台执行：a】',6,8);
 assert.deepEqual(await copied(),['a','']);
 await select('【后台执行：a】',0,8);
 assert.deepEqual(await copied(),['a','【后台执行：a】']);
 await select('【后台执行：主任务】',6);
 assert.deepEqual(await page.evaluate(async()=>{
   const {initPromptEditor}=await import('/features/composer/prompt-editor.js');
   const editor=initPromptEditor(document.body.appendChild(document.createElement('textarea')));
   const ranges=()=>[...(CSS.highlights.get('fox-task-body') || [])].map(range=>range.toString()).sort();
   editor.value='【后台执行：队列】';
   const both=ranges();
   editor.value='';
   editor.remove();
   return [both,ranges()];
 }),[['主任务','队列'],['主任务']]);
 // Closing a task early changes its boundary without changing the number of tasks.
 await select('【后台执行：abc】',7);
 await page.keyboard.insertText('】');
 assert.equal(await page.evaluate(()=>[...CSS.highlights.get('fox-task-body')][0].toString()),'a');
 await page.keyboard.insertText('X');
 assert.equal((await state())[0],'【后台执行：a】Xbc】');
 // Deletion from the body edge cannot consume just one delimiter.
 for(const [pos,key] of [[6,'Control+Backspace'],[9,'Control+Delete']]) {
   await select('【后台执行：abc】',pos);
   await page.keyboard.press(key);
   assert.deepEqual(await state(),['【后台执行：abc】',pos,pos]);
 }
 // Clicking an empty background block places the caret inside, and IME clears/restores its placeholder.
 await select('【后台执行：】',7);
 const bgCloseBox=await page.locator('#prompt-input .bg-task-close').boundingBox();
 const bgOpenBox=await page.locator('#prompt-input .bg-task-open').boundingBox();
 const bgEmpty=()=>page.evaluate(()=>{const c=document.querySelector('#prompt-input .bg-task-close');return [c.classList.contains('is-empty'),c.dataset.placeholder??null];});
 await page.mouse.click(bgCloseBox.x+20,bgCloseBox.y+bgCloseBox.height/2);
 assert.deepEqual(await state(),['【后台执行：】',6,6]);
 await page.mouse.click(bgCloseBox.x+bgCloseBox.width-2,bgCloseBox.y+bgCloseBox.height/2);
 assert.deepEqual(await state(),['【后台执行：】',7,7]);
 await page.mouse.click(bgOpenBox.x+2,bgOpenBox.y+bgOpenBox.height/2);
 assert.deepEqual(await state(),['【后台执行：】',0,0]);
 await page.mouse.click(bgOpenBox.x+bgOpenBox.width*0.6,bgOpenBox.y+bgOpenBox.height/2);
 assert.deepEqual(await state(),['【后台执行：】',6,6]);
 await cdp.send('Input.imeSetComposition',{text:'renwu',selectionStart:5,selectionEnd:5});
 assert.deepEqual(await bgEmpty(),[false,null]);
 await cdp.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0});
 assert.deepEqual(await state(),['【后台执行：】',6,6]);
 assert.deepEqual(await bgEmpty(),[true,'输入后台任务']);
 await cdp.send('Input.imeSetComposition',{text:'renwu',selectionStart:5,selectionEnd:5});
 await cdp.send('Input.insertText',{text:'后台渲染'});
 assert.deepEqual(await state(),['【后台执行：后台渲染】',10,10]);
 assert.deepEqual(await bgEmpty(),[false,null]);
 for(let i=0;i<4;i++) await page.keyboard.press('Backspace');
 assert.deepEqual(await state(),['【后台执行：】',6,6]);
 assert.deepEqual(await bgEmpty(),[true,'输入后台任务']);
 // Sent messages reuse the editor's attachment UI, including decoded folder paths.
 await page.evaluate(async()=>{
   const {renderUserText}=await import('/features/composer/attachment-view.js');
   const host=document.createElement('div');host.id='sent';
   host.innerHTML=renderUserText('⟦latest.yml (6)⟧⟦目录:'+encodeURIComponent('\\\\wsl.localhost/Ubuntu/中文目录')+'⟧ 你好 <img src=x onerror=alert(1)>\n下一行');
   document.body.append(host);
 });
 assert.equal(await page.locator('#sent .prompt-file').count(),2);
 assert.equal(await page.locator('#sent .prompt-file[data-kind=folder]').getAttribute('title'),'\\\\wsl.localhost/Ubuntu/中文目录');
 assert.equal(await page.locator('#sent .prompt-file[data-kind=folder] .prompt-file-name').textContent(),'中文目录');
 assert.equal(await page.locator('#sent img').count(),0);
 assert.ok((await page.locator('#sent').textContent()).includes('你好 <img src=x onerror=alert(1)>\n下一行'));
 // FIFO count cap: newest 100 states survive; crossing the boundary is a no-op.
 await select('',0);await page.keyboard.type('x'.repeat(110));
 for(let i=0;i<110;i++) await page.keyboard.press('Control+z');
 assert.equal((await state())[0],'x'.repeat(11));
 // Large snapshots hit the byte budget first, and the current draft is never truncated.
 await select('a'.repeat(300000),300000);await page.keyboard.type('12345');
 for(let i=0;i<10;i++) await page.keyboard.press('Control+z');
 assert.equal((await state())[0],'a'.repeat(300000)+'123');
 await select('a'.repeat(1100000),1100000);await page.keyboard.type('!');
 await page.keyboard.press('Control+z');
 assert.equal((await state())[0],'a'.repeat(1100000)+'!');
 // Assigning a new draft drops the previous draft's undo snapshots.
 await select('fresh',5);await page.keyboard.press('Control+z');
 assert.equal((await state())[0],'fresh');
 // Arrow navigation uses the same attachment chip before and after accepting history.
 const filePath='/data/attachments/library/uuid.png';
 const fileName='截图.png';
 const historyText='Windows 要安装什么 <b>原样显示</b> ⟦附件:'+encodeURIComponent(JSON.stringify({path:filePath,name:fileName}))+'⟧';
 await page.route('http://fox.test/api/prompt-history**', route=>route.fulfill({json:{entries:[{text:historyText}]}}));
 await page.evaluate(async text=>{
   const {createComposerHistory}=await import('/features/composer/history-controller.js');
   const input=document.querySelector('#prompt-input');
   const {createComposerFocus}=await import('/features/composer/focus.js');
   createComposerFocus({input,root:input.parentElement});
   const history=createComposerHistory({ input, selected:()=>({id:'profile',sessionId:'session'}), confirm:value=>{input.value=value;} });
   input.addEventListener('keydown',history.handle);
   input.value='';
   input.focus();
   await history.record(text);
 },historyText);
 const boxHeight=()=>page.locator('.composer-input').evaluate(node=>node.getBoundingClientRect().height);
 const restingHeight=await boxHeight();
 await page.keyboard.press('ArrowUp');
 const preview=page.locator('.prompt-history-preview');
 await preview.waitFor();
 assert.equal(await boxHeight(),restingHeight,'browsing history keeps the input height');
 const chip=preview.locator('.prompt-file[data-kind=image]');
 assert.equal(await chip.locator('.prompt-file-name').textContent(),'图片');
 assert.equal(await chip.getAttribute('data-path'),filePath);
 assert.equal(await preview.textContent(),'Windows 要安装什么 <b>原样显示</b> 图片');
 assert.equal(await preview.locator('b').count(),0);
 await page.keyboard.press('Enter');
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 assert.deepEqual(await state(),[historyText,historyText.length,historyText.length]);
 assert.equal(await page.locator('#prompt-input .prompt-file-name').textContent(),'图片');
 // Expanding "更多模型" in the real popover must not close the menu via the document click listener.
 await page.evaluate(async()=>{
   const {createModelsController}=await import('/features/models/controller.js');
   const choices=[
     {value:'MODEL_GEMINI_4_NEON',name:'Gemini 4 Neon'},
     {value:'MODEL_GEMINI_4_CARBON',name:'Gemini 4 Carbon'},
     {value:'MODEL_GEMINI_4_HYDROGEN',name:'Gemini 4 Hydrogen'},
     {value:'MODEL_ORCHESTRATOR_NEON',name:'Orchestrator (Neon)'},
     {value:'MODEL_ORCHESTRATOR_CARBON',name:'Orchestrator (Carbon)'},
     {value:'MODEL_ORCHESTRATOR_ARGON',name:'Orchestrator (Argon)'},
     {value:'claude-opus-5.5',name:'Claude Opus 5.5'},
     {value:'claude-sonnet-5-5-2026-11-01',name:'Claude Sonnet 5.5'},
   ];
   const item={id:'agy-1',provider:'antigravity',sessionId:'s1',status:'running',settings:{}};
   createModelsController({
     state:{busy:false,replyPending:false,compacting:false,configOptions:[{id:'model',currentValue:'MODEL_GEMINI_4_NEON',options:choices}]},
     selected:()=>item,
     conversationScope:{capture:()=>()=>true,latest:()=>()=>true},
     resources:{get:()=>({}),set(){},flush:async()=>true},
     queueKey:()=>'agy-1:s1',
     activityFor:()=>({}),
     renderUsage(){},setConfigOptions(){},rebuildCommands(){},
     modelChoices:()=>choices,
     refreshProfileModels:async()=>{},
     refreshCredits:async()=>{},
     pricing:null,
     ensureSession:async()=>true,
     rememberDefaults:async()=>{},
   });
 });
 await page.locator('#current-model').click();
 await page.locator('#model-menu').waitFor({state:'visible'});
 assert.equal(await page.locator('#model-menu [data-model-pick]').count(),3);
 assert.equal(await page.locator('#model-menu [data-model-toggle]').textContent(),'更多模型 · 5');
 assert.equal(await page.locator('#model-menu [data-model-toggle]').getAttribute('aria-expanded'),'false');
 assert.equal(await page.locator('#model-menu [data-model-pick="MODEL_GEMINI_4_CARBON"]').count(),1);
 assert.equal(await page.locator('#model-menu [data-model-pick^="MODEL_ORCHESTRATOR_"], #model-menu [data-model-pick^="claude-"]').count(),0);
 await page.locator('#model-menu [data-model-toggle]').click();
 assert.equal(await page.locator('#model-menu').evaluate(el=>el.classList.contains('hidden')),false,'clicking 更多模型 must keep menu open');
 assert.equal(await page.locator('#model-menu [data-model-pick]').count(),8);
 assert.equal(await page.locator('#model-menu [data-model-toggle]').textContent(),'收起');
 assert.equal(await page.locator('#model-menu [data-model-toggle]').getAttribute('aria-expanded'),'true');
 await page.locator('#model-menu [data-model-toggle]').click();
 assert.equal(await page.locator('#model-menu').evaluate(el=>el.classList.contains('hidden')),false,'clicking 收起 must keep menu open');
 assert.equal(await page.locator('#model-menu [data-model-pick]').count(),3);
 await page.locator('#prompt-input').click();
 assert.equal(await page.locator('#model-menu').evaluate(el=>el.classList.contains('hidden')),true,'clicking outside closes menu');
 console.log('prompt editor history browser PASS');
} finally {await releaseBrowser();}
