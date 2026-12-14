import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-context-ui-'));
const base = 'http://127.0.0.1:14251';
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: dir, PORT:'14251', HOST:'127.0.0.1', FOX_FIXTURE_CONTEXT:'1' }, stdio:['ignore','pipe','pipe'] });
let browser;
const api = async (route, body) => {
  const response = await fetch(base + '/api/' + route, { method:'POST', headers:{'content-type':'application/json'},body:JSON.stringify(body) });
  const data = await response.json(); assert.ok(response.ok,JSON.stringify(data));return data;
};
try {
  await once(server.stdout,'data');
  const {instance} = await api('instances',{provider:'codex',name:'Context',codexPath:path.resolve('test/fixtures/codex.mjs')});
  const route = `instances/${instance.id}`;
  const { sessionId } = await api(route+'/sessions',{}); await api(route+'/prompt',{sessionId,text:'context counters'});
  browser=await chromium.launch({headless:true,...(process.env.FOX_CHROMIUM_PATH?{executablePath:process.env.FOX_CHROMIUM_PATH}:{}),args:['--no-sandbox']});
  const page=await browser.newPage({viewport:{width:1200,height:900}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base);await page.waitForFunction(()=>document.querySelector('#context-usage').textContent==='上下文 12.0%');
  const title=await page.locator('#context-usage').getAttribute('title');
  assert.match(title,/已用 22,560 tokens/);assert.match(title,/余量 77,440 tokens/);assert.match(title,/总量 100,000 tokens/);assert.match(title,/12,000 token 固定基线/);
  assert.match(title,/最近请求.*未命中输入 1,000.*缓存读 19,000/);
  await page.reload();await page.waitForFunction(()=>document.querySelector('#context-usage').textContent==='上下文 12.0%');
  await page.locator('#current-model').click();await page.locator('#model-menu [data-model-pick]').filter({hasText:'Model B'}).click();
  await page.waitForFunction(()=>document.querySelector('#context-usage').textContent==='上下文 —');
  assert.deepEqual(errors,[]);
  console.log('Context UI: native counters and Codex percentage, reload/resume and model invalidation PASS');
} finally {await browser?.close();server.kill();if(server.exitCode===null)await once(server,'exit');await fs.rm(dir,{recursive:true,force:true,maxRetries:10});}
