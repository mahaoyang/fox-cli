import { readPublicAsset } from './fixture-files.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const {chromium} = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const browser = await chromium.launch({headless:true,executablePath:process.env.FOX_CHROMIUM_PATH,args:['--no-sandbox']});
try {
 const page=await browser.newPage();
 await page.route('http://fox.test/**',async route=>{
  const name=new URL(route.request().url()).pathname;
  if(name==='/') return route.fulfill({contentType:'text/html',body:'<html></html>'});
  return route.fulfill({contentType:'text/javascript',body:await readPublicAsset(name)});
 });
 await page.goto('http://fox.test/');
 const result=await page.evaluate(async()=>{
  const {resizeInlineImage}=await import('/modules/image-resize.js');
  const canvas=document.createElement('canvas');canvas.width=3000;canvas.height=1800;
  const ctx=canvas.getContext('2d');ctx.fillStyle='#ddd';ctx.fillRect(0,0,3000,1800);ctx.fillStyle='#111';ctx.font='40px sans-serif';ctx.fillText('Screenshot text',20,70);
  const blob=await new Promise(r=>canvas.toBlob(r,'image/png'));const file=new File([blob],'screen.png',{type:'image/png'});
  const sizes={};
  for(const provider of ['codex','kiro','other']){const resized=await resizeInlineImage(file,provider);const image=await createImageBitmap(resized);sizes[provider]=[image.width,image.height];image.close();}
  const small=new File([await new Promise(r=>{canvas.width=120;canvas.height=80;canvas.toBlob(r);})],'small.png');
  return {sizes,disabled:await resizeInlineImage(file,'codex',false)===file,small:await resizeInlineImage(small,'codex')===small,bad:await resizeInlineImage(new File(['bad'],'bad.png'),'kiro') instanceof File};
 });
 assert.deepEqual(result.sizes,{codex:[2048,1229],kiro:[1568,941],other:[1568,941]});assert.ok(result.disabled&&result.small&&result.bad);
 console.log('image resize browser PASS');
}finally{await browser.close();}
