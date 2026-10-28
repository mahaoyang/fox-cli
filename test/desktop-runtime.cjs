const assert = require('node:assert/strict');
const { decode, discoverWsl, chooseRuntime, wslLaunch } = require('../electron/runtime.cjs');
(async () => {
 assert.equal(decode(Buffer.from('Ubuntu\r\n','utf16le')),'Ubuntu');
 const calls=[];
 const run=async(command,args)=>{calls.push(args);if(args[0]==='--list')return{stdout:Buffer.from('docker-desktop\r\nDebian\r\nUbuntu\r\n','utf16le')};if(args[0]==='--exec')return{stdout:Buffer.from('Ubuntu')};return{stdout:Buffer.from('x86_64\n')};};
 const detected=await discoverWsl(run,'wsl.exe');
 assert.deepEqual(detected.distros,['Ubuntu','Debian']);
 assert.ok(!calls.some(args=>args.includes('docker-desktop')));
 assert.equal(chooseRuntime(null,[]).mode,'native');
 assert.equal(chooseRuntime(null,detected.distros).mode,'wsl');
 assert.equal(chooseRuntime({mode:'native'},detected.distros).mode,'native');
 assert.equal(chooseRuntime({mode:'wsl',distro:'gone'},['Debian']).distro,'Debian');
 assert.equal(chooseRuntime({mode:'wsl'},[]).mode,'native');
 assert.deepEqual((await discoverWsl(async()=>{throw Error('missing')},'wsl.exe')).distros,[]);
 const launch=await wslLaunch('C:\\Program Files\\Fox CLI',{distro:'Debian'},'wsl.exe',async(command,args)=>({stdout:Buffer.from(args.includes('wslpath') ? '/mnt/c/Program Files/Fox CLI' : 'v24.11.1')}));
 assert.equal(launch.args[1],'Debian');
 assert.ok(launch.args.at(-1).includes("'/mnt/c/Program Files/Fox CLI/node-linux'"));
 const legacy = await wslLaunch('C:\\Fox CLI',{distro:'Debian'},'wsl.exe',async(command,args)=>{
   if(args.includes('wslpath')) return {stdout:Buffer.from('/mnt/c/Fox CLI')};
   if(args.includes('/mnt/c/Fox CLI/node-linux')) throw new Error('missing');
   return {stdout:Buffer.from('v24.11.1')};
 });
 assert.ok(legacy.args.at(-1).includes("'/mnt/c/Fox CLI/backend/server.mjs'"));
 await assert.rejects(wslLaunch('C:\\Fox CLI',{distro:'Debian'},'wsl.exe',async(command,args)=>{
   if(args.includes('wslpath')) return {stdout:Buffer.from('/mnt/c/Fox CLI')};
   throw new Error('not executable');
 }),/WSL 后端 Node/);
 console.log('PASS: WSL discovery, UTF-16 output, default distro, exclusions, native fallback and quoted launch');
})().catch(e=>{console.error(e);process.exitCode=1});
