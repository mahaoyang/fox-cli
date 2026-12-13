import { readPublicAsset } from './fixture-files.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const {chromium}=await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.FOX_CHROMIUM_PATH,args:['--no-sandbox']});
try {
 const page=await browser.newPage({viewport:{width:500,height:400}});
 await page.route('http://fox.test/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  return route.fulfill(path==='/' ? {contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/ui/index.css"><button id="target" title="全局提示">Hover</button><div id="dynamic"></div>'} : {contentType:path.endsWith('.css')?'text/css':'text/javascript',body:await readPublicAsset(path)});
 });
 await page.goto('http://fox.test/');
 await page.locator('#target').hover();
 await page.evaluate(async()=>{const {initTooltips}=await import('/modules/hover-cards.js');initTooltips();});
 const target=page.locator('#target'),tip=page.locator('#app-tooltip');
 await target.evaluate(el=>{el.title='启动刷新';});
 assert.equal(await target.getAttribute('title'),'');
 await page.locator('#app-tooltip:not(.hidden)').waitFor({timeout:3000});
 assert.equal(await tip.textContent(),'启动刷新');
 await target.evaluate(el=>{el.title='全局提示';});
 assert.equal(await tip.textContent(),'全局提示');
 for(const tone of ['light','dark']) {
  await page.mouse.move(450,350);await page.evaluate(tone=>document.documentElement.dataset.tone=tone,tone);
  await target.hover();await page.locator('#app-tooltip:not(.hidden)').waitFor();
  assert.equal(await tip.textContent(),'全局提示');assert.equal(await target.getAttribute('title'),'');
  const colors=await tip.evaluate(el=>{const s=getComputedStyle(el);return [s.backgroundColor,s.color];});
  assert.deepEqual(colors,tone==='dark'?['rgb(34, 37, 27)','rgb(240, 233, 216)']:['rgb(243, 237, 223)','rgb(41, 43, 35)']);
  await page.keyboard.press('Escape');assert.ok(await tip.evaluate(el=>el.classList.contains('hidden')));
  assert.equal(await target.getAttribute('title'),'');
  await page.mouse.move(450,350);
  assert.equal(await target.getAttribute('title'),'全局提示');
 }
 // Dynamically created targets, long paths, viewport bounds, and title updates.
 await page.evaluate(()=>{document.querySelector('#dynamic').innerHTML='<button id="new" style="position:fixed;right:0;bottom:0" title="'+('/long/path/'.repeat(200))+'">Dynamic</button>';});
 await page.locator('#new').hover();await page.locator('#app-tooltip:not(.hidden)').waitFor();
 const box=await tip.boundingBox();assert.ok(box.x>=8 && box.y>=8 && box.x+box.width<=492 && box.y+box.height<=392);
 await page.evaluate(()=>document.querySelector('#new').title='updated');assert.equal(await tip.textContent(),'updated');
 // Keyboard focus also exposes hints; removing the target closes the tooltip.
 await page.mouse.move(450,200);await page.keyboard.press('Tab');await page.locator('#new').focus();await page.locator('#app-tooltip:not(.hidden)').waitFor();
 assert.equal(await tip.textContent(),'updated');await page.locator('#new').evaluate(el=>el.remove());
 await page.waitForFunction(()=>document.querySelector('#app-tooltip').classList.contains('hidden'));
 console.log('hover cards browser PASS');
}finally {await browser.close();}
