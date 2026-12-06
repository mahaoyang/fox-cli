const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { decode, discoverWsl, chooseRuntime, wslLaunch } = require('../electron/runtime.cjs');
(async () => {
 assert.equal(decode(Buffer.from('Ubuntu\r\n','utf16le')),'Ubuntu');
 const calls=[];
 const run=async(command,args)=>{calls.push(args);return{stdout:Buffer.from('docker-desktop\r\nUbuntu\r\nDebian\r\n','utf16le')};};
 const detected=await discoverWsl(run,'wsl.exe');
 assert.deepEqual(detected.distros,['Ubuntu','Debian']);
 assert.deepEqual(calls,[['--list','--quiet']], 'discovery must not boot distributions');
 assert.equal(chooseRuntime(null,[]).mode,'native');
 assert.equal(chooseRuntime(null,detected.distros).mode,'wsl');
 assert.equal(chooseRuntime({mode:'native'},detected.distros).mode,'native');
 assert.equal(chooseRuntime({mode:'wsl',distro:'gone'},['Debian']).distro,'Debian');
 assert.equal(chooseRuntime({mode:'wsl'},[]).mode,'native');
 assert.deepEqual((await discoverWsl(async()=>{throw Error('missing')},'wsl.exe')).distros,[]);
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"fox launch ' "));
 try {
  fs.writeFileSync(path.join(root,'wslpath'), '#!/bin/sh\nprintf \'%s\' "$2"\n', {mode:0o755});
  const launch=await wslLaunch(root,{distro:'Debian'},'wsl.exe');
  assert.equal(launch.args[1],'Debian');
  assert.equal(launch.command,'wsl.exe');
  const execute=()=>execFileSync('sh',['-c',launch.args.at(-1)],{encoding:'utf8',stdio:['ignore','pipe','pipe'],env:{...process.env,PATH:`${root}:${process.env.PATH}`}});
  assert.throws(execute,/WSL 后端 Node/);
  const install=directory=>{
   fs.mkdirSync(directory,{recursive:true});
   fs.writeFileSync(path.join(directory,'node-linux'),'#!/bin/sh\nprintf "%s|%s" "$1" "$PORT"\n',{mode:0o755});
   fs.writeFileSync(path.join(directory,'server.mjs'),'');
  };
  install(path.join(root,'backend'));
  assert.equal(execute(),`${root}/backend/server.mjs|41877`);
  install(root);
  fs.chmodSync(path.join(root, 'node-linux'), 0o644);
  assert.equal(execute(),`${root}/server.mjs|41877`);
 } finally {fs.rmSync(root,{recursive:true,force:true});}
 console.log('PASS: WSL discovery without boot probes, quoted direct exec, legacy layout and missing runtime');
})().catch(e=>{console.error(e);process.exitCode=1});
