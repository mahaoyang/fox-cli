import { createCodexLoginStorage } from '../server/infrastructure/providers/codex-login-storage.mjs';
import { createCodexAdapter } from '../server/infrastructure/providers/codex.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createCodexLogin } from '../server/application/accounts/codex-login.mjs';
import { createProfileStore } from '../server/infrastructure/files/profiles.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'fox-codex-login-'));
const importingProfiles=new Set(),loginProcesses=new Map(),events=[];
const store=createProfileStore(root,importingProfiles);
const old=path.join(store.ensureProfile('account').CODEX_HOME,'auth.json');fs.writeFileSync(old,JSON.stringify({testAccount:'old'}));
const waitFor=async fn=>{for(let n=0;n<100;n++){if(fn())return;await new Promise(r=>setTimeout(r,30));}throw new Error('Timed out');};
let spawned=0,stopped=0,gate;
const login=createCodexLogin({ createCodexAdapter, stageCodexLogin: createCodexLoginStorage(store),importingProfiles,loginProcesses,runtimes:{resolve:async()=>{if(gate)await gate;return path.resolve('test/fixtures/codex.mjs');}},applyProxy:async()=>{},spawn:(binary,args,options)=>{spawned++;return spawn(binary,args,{...options,env:{...options.env,FOX_FIXTURE_LOGIN:'success'}});},publish:(id,event,data)=>events.push({id,event,data}),stopAcpAndWait:async()=>{assert.equal(JSON.parse(fs.readFileSync(old)).testAccount,'old');stopped++;}});
try {
 await login.start({id:'account',cwd:root});
 await waitFor(()=>events.some(e=>e.event==='login-exit'&&e.data.code===0));
 await waitFor(()=>loginProcesses.size===0);
 assert.equal(JSON.parse(fs.readFileSync(old)).testAccount,'new');assert.equal(stopped,1);assert.equal(importingProfiles.size,0);
 fs.writeFileSync(old,JSON.stringify({testAccount:'retained'}));
 let release;gate=new Promise(r=>release=r);const preparing=login.start({id:'account',cwd:root});await new Promise(r=>setImmediate(r));await login.cancel('account');release();await preparing;
 assert.equal(spawned,1,'cancellation before download completes prevents process launch');assert.equal(JSON.parse(fs.readFileSync(old)).testAccount,'retained');assert.equal(importingProfiles.size,0);
 console.log('PASS: Codex staged login commits only on success, stops old connection before replacement, cleans staging and cancels during preparation');
} finally {for(const p of loginProcesses.values())p.kill();fs.rmSync(root,{recursive:true,force:true});}
