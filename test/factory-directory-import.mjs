import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProfileStore } from '../server/infrastructure/files/profiles.mjs';
import { exportProfile, validateProfileEntry, restoreProfile } from '../server/infrastructure/files/profile-transfer.mjs';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-import-test-'));
try {
 const source = path.join(root, 'source'); fs.mkdirSync(path.join(source, '.factory'), {recursive:true});
 for (const name of ['auth.v2.file','auth.v2.key']) fs.writeFileSync(path.join(source,'.factory',name), Buffer.from([0,255,10,42]));
 fs.writeFileSync(path.join(source,'.factory','settings.json'),'{}');
 const store=createProfileStore(path.join(root,'data'),new Set());
 for (const [id,dir] of [['user',source],['direct',path.join(source,'.factory')]]) {
  assert.equal((await store.importProfile(dir,id,'factory')).loginImported,true);
  assert.equal(fs.existsSync(path.join(store.instanceHome(id),'.factory','settings.json')),false);
 }
 const exported=exportProfile({name:'Factory',provider:'factory'},store.instanceHome('user'));
 const validated=validateProfileEntry(exported); const restored=path.join(root,'restored');await restoreProfile(validated,restored);
 for(const name of ['auth.v2.file','auth.v2.key']) assert.deepEqual(fs.readFileSync(path.join(restored,'.factory',name)),Buffer.from([0,255,10,42]));
 assert.throws(()=>validateProfileEntry({...exported,files:{}}));
 console.log('PASS Factory directory import and binary credential export/restore');
} finally {fs.rmSync(root,{recursive:true,force:true});}
