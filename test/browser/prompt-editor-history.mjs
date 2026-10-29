import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const {chromium}=await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.FOX_CHROMIUM_PATH,args:['--no-sandbox']});
try {
 const page=await browser.newPage();
 await page.route('http://fox.test/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  return route.fulfill(path==='/' ? {contentType:'text/html',body:'<textarea id="prompt-input"></textarea>'} : {contentType:'text/javascript',body:await fs.readFile('public'+path)});
 });
 await page.goto('http://fox.test/');
 await page.evaluate(async()=>{const {initPromptEditor}=await import('/modules/prompt-editor.js');initPromptEditor();});
 const state=()=>page.evaluate(()=>{const e=document.querySelector('#prompt-input');return [e.value,e.selectionStart,e.selectionEnd];});
 const select=(text,start,end=start)=>page.evaluate(({text,start,end})=>{const e=document.querySelector('#prompt-input');if(text!==null)e.value=text;e.focus();e.setSelectionRange(start,end);},{text,start,end});
 // Undo insertion in the middle returns to its original position; redo restores its end.
 await select('abcdef',2);await page.keyboard.type('X');await page.keyboard.press('Control+z');
 assert.deepEqual(await state(),['abcdef',2,2]);
 await page.keyboard.press('Control+Shift+z');assert.deepEqual(await state(),['abXcdef',3,3]);
 // Replacement restores the original selected text.
 await select('abcdef',1,4);await page.keyboard.type('Z');await page.keyboard.press('Control+z');
 assert.deepEqual(await state(),['abcdef',1,4]);
 // Deletion and an atomic file chip preserve the pre-edit selection.
 const token='⟦example.txt⟧';await select('a'+token+'b',1+token.length);
 await page.keyboard.press('Backspace');assert.deepEqual(await state(),['ab',1,1]);
 await page.keyboard.press('Control+z');assert.deepEqual(await state(),['a'+token+'b',1+token.length,1+token.length]);
 // Programmatic insertions (paste, attachments, slash commands) use the same history.
 await select('abcdef',2,4);
 await page.evaluate(()=>{const e=document.querySelector('#prompt-input');e.setRangeText('hello');e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste'}));});
 await page.keyboard.press('Control+z');assert.deepEqual(await state(),['abcdef',2,4]);
 await page.keyboard.press('Control+y');assert.deepEqual(await state(),['abhelloef',7,7]);
 // A new edit after undo discards the redo branch.
 await page.keyboard.press('Control+z');await page.keyboard.type('!');await page.keyboard.press('Control+y');
 assert.deepEqual(await state(),['ab!ef',3,3]);
 // Sent messages reuse the editor's attachment UI, including decoded folder paths.
 await page.evaluate(async()=>{
   const {renderUserText}=await import('/modules/attachment-view.js');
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
 console.log('prompt editor history browser PASS');
} finally {await browser.close();}
