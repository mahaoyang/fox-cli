import { readPublicAsset } from './fixture-files.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const browser = await chromium.launch({ ...(process.env.FOX_CHROMIUM_PATH ? { executablePath: process.env.FOX_CHROMIUM_PATH } : {}), headless:true,args:['--no-sandbox'] });
try {
 const page=await browser.newPage({viewport:{width:900,height:500}});
 await page.route('http://fox.test/**',async route=>{
  const pathname=new URL(route.request().url()).pathname;
  if(pathname==='/') return route.fulfill({contentType:'text/html',body:'<link rel="stylesheet" href="/ui/index.css"><button id="flow-toggle"></button><button id="storybook-toggle"></button><textarea id="prompt-input"></textarea><div class="chat-body"><div class="chat-transcript"><div id="messages" class="messages"></div></div></div><span id="session-credits"></span><script src="/vendor/marked.js"></script><script src="/vendor/purify.js"></script>'});
  try {await route.fulfill({contentType:pathname.endsWith('.css')?'text/css':'text/javascript',body:await readPublicAsset(pathname)});} catch {await route.fulfill({status:404,body:''});}
 });
 await page.goto('http://fox.test/');
 await page.evaluate(async()=>{
  const {createConversationView}=await import('/features/conversation/conversation-view.js');
  const {esc}=await import('/ui/dom.js');
  window.replyState={busy:true,messages:[{role:'assistant',text:'已完成的段落。\n'+ '正在检查输入与输出，'.repeat(30)+'最新尾部',final:false}]};
  window.compacting=false;
  window.replyView=createConversationView({state:replyState,selected:()=>({provider:'codex'}),renderQueue(){},isCompacting:()=>compacting,compactElapsed:()=> '3s',aiMarker:()=>'<svg class="ai-marker" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4" fill="currentColor"/></svg>',icon:()=>'',esc});
  replyView.renderMessages();window.liveNode=document.querySelector('[data-live-status]');
 });
 assert.ok((await page.locator('.receiving-text').innerText()).endsWith('最新尾部'));
 assert.equal(await page.locator('.reply-tail').evaluate(el=>{
  const range=document.createRange(),text=el.firstChild;
  range.setStart(text,text.length-4);range.setEnd(text,text.length);
  const tail=range.getBoundingClientRect(),clip=el.parentElement.getBoundingClientRect();
  return tail.left>=clip.left && tail.right<=clip.right+1;
 }),true);
 assert.equal(await page.locator('.receiving-text').evaluate(e=>e.getBoundingClientRect().height),24);
 assert.equal(await page.locator('.reply-activity-dot').count(), 0, 'no trailing dot');
 assert.ok(await page.locator('[data-live-status]').evaluate(el => {
  const marker = el.querySelector('.ai-marker').getBoundingClientRect();
  const label = el.querySelector('.reply-activity-label').getBoundingClientRect();
  return Math.abs(marker.y + marker.height / 2 - label.y - label.height / 2) < 1;
 }), 'marker and label share a vertical center');
 assert.equal(await page.locator('[data-live-status]').evaluate(el => getComputedStyle(el).animationName), 'reply-breathe');
 await page.screenshot({path:'/tmp/fox-reply-activity.png'});
 const fadeGap=()=>page.locator('.receiving-text').evaluate(el=>({start:el.querySelector('.reply-tail').getBoundingClientRect().left-el.getBoundingClientRect().left,fade:parseFloat(getComputedStyle(el).paddingLeft)}));
 let gap=await fadeGap();
 assert.ok(gap.start<0,'long text overflows into the fade');
 await page.evaluate(()=>{window.longText=replyState.messages.at(-1).text;replyState.messages.at(-1).text='Read';replyView.renderMessages();});
 gap=await fadeGap();
 assert.ok(gap.start>=gap.fade-.5,'text that fits stays clear of the fade');
 await page.screenshot({path:'/tmp/fox-reply-short.png'});
 await page.evaluate(()=>{replyState.messages.at(-1).text=longText;replyView.renderMessages();});
 await page.evaluate(()=>{replyState.messages.at(-1).text+='，继续输出';replyView.renderMessages();});
 assert.equal(await page.evaluate(()=>liveNode===document.querySelector('[data-live-status]')),true);
 await page.evaluate(()=>{replyState.messages.at(-1).final=true;compacting=true;replyView.renderMessages();});
 assert.equal(await page.locator('#compact-elapsed').innerText(),'3s');
 await page.evaluate(()=>{replyView.renderMessages();replyState.busy=false;replyView.renderMessages();});
 assert.equal(await page.locator('[data-live-status]').count(),0);
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.evaluate(()=>{replyState.busy=true;replyView.renderMessages();});
 assert.equal(await page.locator('[data-live-status]').evaluate(e=>getComputedStyle(e).animationName),'none');
 console.log('PASS: latest tail, stable activity node, fixed height, compaction, completion and reduced motion');
} finally {await browser.close();}
