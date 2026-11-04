import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { probeRuntime } from '../server/infrastructure/providers/runtime-probe.mjs';
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-probe-test-'));
const binary = path.join(root, 'cli');
try {
  await fs.writeFile(binary, `#!/usr/bin/env node
import {createInterface} from 'node:readline';
import fs from 'node:fs';
if(process.env.HOME.includes('profiles/probe')) {
 if(!fs.existsSync(process.env.CODEX_HOME+'/auth.json') || fs.existsSync(process.env.CODEX_HOME+'/sessions')) process.exit(4);
}
if(process.env.OPENAI_API_KEY || process.env.AWS_PROFILE) process.exit(2);
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line); if(m.id==null)return;
 if(m.method==='initialize') process.stdout.write(JSON.stringify({id:m.id,result:m.jsonrpc?{protocolVersion:1,agentCapabilities:{}}:{userAgent:'fixture'}})+'\\n');
 else if(m.method==='config/read') process.stdout.write(JSON.stringify({id:m.id,result:{config:{}}})+'\\n');
 else process.exit(3);
});`, {mode:0o700});
  // Use .mjs so Node treats the temporary executable as an ES module.
  const executable = binary + '.mjs'; await fs.rename(binary, executable);
  const oldKey = process.env.OPENAI_API_KEY, oldProfile = process.env.AWS_PROFILE;
  try {
    process.env.OPENAI_API_KEY = 'test-do-not-forward'; process.env.AWS_PROFILE = 'test-do-not-forward';
    for (const name of ['codex', 'kiro-cli']) assert.equal((await probeRuntime(name, executable)).handshake, true);
  } finally {
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = oldKey;
    if (oldProfile === undefined) delete process.env.AWS_PROFILE; else process.env.AWS_PROFILE = oldProfile;
  }
  const profileHome = path.join(root, 'account');
  await fs.mkdir(path.join(profileHome, '.codex'), { recursive: true });
  const auth = JSON.stringify({ fixture: 'credential' });
  await fs.writeFile(path.join(profileHome, '.codex', 'auth.json'), auth);
  await fs.mkdir(path.join(profileHome, '.codex', 'sessions'));
  await fs.writeFile(path.join(profileHome, '.codex', 'sessions', 'old'), 'history');
  const report = await probeRuntime('codex', executable, { profileHome });
  assert.equal(report.mode, 'account');
  assert.equal(report.handshake, true);
  assert.equal(await fs.readFile(path.join(profileHome, '.codex', 'auth.json'), 'utf8'), auth);
  assert.equal((await probeRuntime('codex', executable)).mode, 'anonymous');
  console.log('PASS: isolated real-process probes, ACP/App Server envelopes, credentials stripped, no generation requests');
} finally { await fs.rm(root, {recursive:true,force:true}); }
