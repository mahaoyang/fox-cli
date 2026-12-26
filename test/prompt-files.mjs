import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { addFile, referencePath, previewFile, promptBlocks, searchFiles, localFile, collectAttachments } from '../server/infrastructure/files/attachments.mjs';
import { attachmentAdapter, attachmentMode } from '../shared/policies/attachment-adapters/index.js';
import commonAttachmentPolicy from '../shared/policies/attachment-adapters/common.js';
import { codexInput } from '../server/infrastructure/providers/codex.mjs';
const home=await fs.mkdtemp(path.join(os.tmpdir(),'fox-files-'));
try {
 const cwd=path.join(home,'workspace'); await fs.mkdir(cwd);
 const entry={sessionId:'test-session',cwd};
 await fs.writeFile(path.join(cwd,'hello world.txt'),'本地文件内容');
 await fs.mkdir(path.join(cwd,'node_modules'));await fs.writeFile(path.join(cwd,'node_modules','hidden.txt'),'excluded');
 await fs.symlink(home,path.join(cwd,'escape'));
 assert.deepEqual((await searchFiles(cwd,'world')).files,['hello world.txt']);
 assert.equal((await searchFiles(cwd,'hidden')).files.length,0);
 await assert.rejects(localFile(cwd,'../outside'),/ENOENT|会话目录/);
 const local=await addFile(entry,home,{path:'hello world.txt'});
 for (const provider of ['kiro','codex']) {
   const reference = await addFile(entry,home,{nativePath:path.join(cwd,'hello world.txt')},provider);
   assert.equal(reference.token,local.token);
   assert.equal(entry.files,undefined,'workspace references do not register uploads');
   assert.equal((await previewFile(entry,reference.token)).path,path.join(cwd,'hello world.txt'));
 }
 await fs.writeFile(path.join(home,'external.txt'),'external');
 for (const nativePath of [path.join(home,'external.txt'), path.join(cwd,'missing-file')]) {
   const original = await addFile(entry,home,{nativePath});
   assert.equal(original.token,`⟦路径:${encodeURIComponent(nativePath)}⟧`);
   assert.ok((await promptBlocks(original.token,entry))[0].text.includes(nativePath));
   assert.equal(entry.files,undefined);
 }
 await assert.rejects(addFile(entry,home,{nativePath:'relative.txt'}),/完整路径/);
 const legacy = {cwd,files:{'⟦old-local.txt⟧':{path:path.join(cwd,'hello world.txt'),name:'hello world.txt',local:true}}};
 assert.match((await promptBlocks('⟦old-local.txt⟧',legacy,{provider:'kiro'}))[0].text,/未附带文件内容/);
 assert.equal((await previewFile(legacy,'⟦old-local.txt⟧')).text,'本地文件内容');
 const upload=await addFile(entry,home,{name:'note.md',data:Buffer.from('# attachment').toString('base64')});
 const uploadHash=createHash('sha256').update('# attachment').digest('hex');
 const beforeUploads=await fs.readdir(path.dirname(entry.files[upload.token].path));
 assert.equal((await addFile(entry,home,{name:'renamed.md',hash:uploadHash})).token,upload.token);
 assert.equal((await addFile(entry,home,{name:'renamed.md',data:Buffer.from('# attachment').toString('base64')})).token,upload.token);
 assert.deepEqual(await fs.readdir(path.dirname(entry.files[upload.token].path)),beforeUploads);
 delete entry.files[upload.token].hash;
 assert.equal((await addFile(entry,home,{name:'legacy.md',hash:uploadHash})).token,upload.token);
 assert.equal((await addFile(entry,home,{name:'different.txt',hash:uploadHash})).missing,true);
 assert.equal((await addFile({sessionId:'other',cwd},home,{name:'note.md',hash:uploadHash})).missing,true);
 await assert.rejects(addFile(entry,home,{name:'note.md',hash:'0'.repeat(64),data:Buffer.from('mismatch').toString('base64')}),/哈希校验/);
 // Same name and size do not identify a version. Check the bytes at reuse
 // even if a library copy has since been changed through a local file tool.
 const revision = text => ({name:'draft.txt',data:Buffer.from(text).toString('base64')});
 const firstDraft = await addFile(entry,home,revision('draft A'));
 const secondDraft = await addFile(entry,home,revision('draft B'));
 assert.notEqual(firstDraft.token,secondDraft.token);
 const firstRef = entry.files[firstDraft.token];
 await fs.writeFile(firstRef.path,'draft C');
 assert.equal((await addFile(entry,home,{name:'draft.txt',hash:firstRef.hash})).missing,true);
 const fresh = await addFile(entry,home,revision('draft A'));
 assert.notEqual(fresh.token,firstDraft.token);
 assert.match((await promptBlocks(fresh.token,entry))[0].text,/draft A/);
 assert.match((await promptBlocks(secondDraft.token,entry))[0].text,/draft B/);
 assert.equal((await previewFile(entry,firstDraft.token)).sha256, createHash('sha256').update('draft C').digest('hex'));
 const deleted=await addFile(entry,home,{name:'deleted.md',data:Buffer.from('deleted upload').toString('base64')});
 await fs.rm(entry.files[deleted.token].path);
 assert.equal((await addFile(entry,home,{name:'deleted.md',hash:entry.files[deleted.token].hash})).missing,true);
 delete entry.files[deleted.token];
 const png=await addFile(entry,home,{name:'image.png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='});
 assert.equal((await previewFile(entry,png.token)).kind,'image');
 assert.equal((await previewFile(entry,upload.token)).text,'# attachment');
 assert.equal((await previewFile(entry,upload.token)).path,entry.files[upload.token].path);
 const pathToken=file=>`⟦路径:${encodeURIComponent(file)}⟧`;
 assert.equal((await previewFile(entry,pathToken(entry.files[png.token].path))).kind,'image');
 assert.equal((await previewFile(entry,pathToken(entry.files[upload.token].path))).text,'# attachment');
 assert.equal((await previewFile(entry,pathToken(cwd))).kind,'none');
 assert.equal((await previewFile(entry,pathToken(path.join(cwd,'missing.png')))).kind,'none');
 assert.equal((await previewFile(entry,'⟦路径:%ZZ⟧')).kind,'none');
 assert.equal((await previewFile(entry,pathToken('relative.txt'))).kind,'none');

 assert.equal((await previewFile(entry,'⟦missing⟧')).kind,'none');
 const generic=await addFile(entry,home,{name:'opaque.xyz',data:Buffer.from('unknown format').toString('base64')});
 assert.equal((await previewFile(entry,generic.token)).kind,'none');
 const long=await addFile(entry,home,{name:'long.txt',data:Buffer.from(('x'.repeat(300)+'\n').repeat(100)).toString('base64')});
 const preview=await previewFile(entry,long.token); assert.equal(preview.truncated,true);assert.ok(preview.text.length<=1000);assert.ok(preview.text.split('\n').length<=8);
 const html=await addFile(entry,home,{name:'unsafe.html',data:Buffer.from('<script>alert(1)</script>').toString('base64')});
 assert.equal((await previewFile(entry,html.token)).kind,'text');
 assert.equal(attachmentMode('kiro',{name:'note.txt',size:250000}),'text');
 assert.equal(attachmentAdapter('unknown'),commonAttachmentPolicy);
 assert.equal(attachmentAdapter('codex').inlineTextBytes,commonAttachmentPolicy.inlineTextBytes);
 assert.equal(attachmentAdapter('codex').inlineImageBytes,commonAttachmentPolicy.inlineImageBytes);
 assert.equal(attachmentAdapter('codex').sourceImageInputBytes,1024*1024*1024);
 assert.equal(attachmentMode('codex',{name:'image.png',size:commonAttachmentPolicy.inlineImageBytes+1}),'path');
 assert.equal(attachmentAdapter('kiro').expandedPromptBytes,commonAttachmentPolicy.expandedPromptBytes);
 assert.equal(attachmentMode('kiro',{name:'note.txt',size:250001}),'path');
 assert.equal(attachmentMode('codex',{name:'note.txt',size:65536}),'text');
 assert.equal(attachmentMode('codex',{name:'note.txt',size:65537}),'path');
 assert.equal(attachmentMode('kiro',{name:'image.png',size:100,native:true}),'path');
 assert.equal(attachmentMode('codex',{name:'image.png',size:100,native:true}),'path');
 for(const provider of ['kiro','codex']) assert.equal(attachmentMode(provider,{name:'clip.mp4',size:1}),'path');
 await assert.rejects(addFile(entry,home,{name:'too-large.txt',data:Buffer.alloc(300000,65).toString('base64')},'kiro'),/不上传或复制/);
 const kiroImages=await promptBlocks(Array(12).fill(png.token).join(' '),entry,{provider:'kiro',image:true});
 assert.equal(kiroImages.filter(block=>block.type==='image').length,10);
 const pathImages=kiroImages.filter(block=>block.type==='text' && block.text.includes('[本地文件：'));
 assert.equal(pathImages.length,2);
 // Reusing this session and its uploads in subsequent interactions gets a fresh budget.
 for(let turn=0;turn<3;turn++) {
   assert.equal((await promptBlocks(Array(10).fill(png.token).join(' '),entry,{provider:'kiro',image:true})).filter(block=>block.type==='image').length,10);
 }

 for(const block of pathImages) assert.ok(block.text.includes(JSON.stringify(entry.files[png.token].path)));
 assert.equal((await promptBlocks(Array(12).fill(png.token).join(' '),entry,{provider:'codex',image:true})).filter(block=>block.type==='image').length,12);
 const largePath=path.join(cwd,'large.txt');await fs.writeFile(largePath,'L'.repeat(100*1024));
 const largeRef=await addFile(entry,home,{path:'large.txt'});
 const largePreview=await previewFile(entry,pathToken(largePath));
 assert.equal(largePreview.kind,'text');assert.equal(largePreview.truncated,true);assert.ok(largePreview.text.length<=1000);
 const hugeText=path.join(cwd,'huge.txt');const handle=await fs.open(hugeText,'w');await handle.write(('bounded preview\n').repeat(600));await handle.truncate(20*1024*1024);await handle.close();
 assert.match((await previewFile(entry,pathToken(hugeText))).text,/bounded preview/);

 const largeBlocks=await promptBlocks(largeRef.token,entry,{});
 assert.ok((await promptBlocks(largeRef.token,entry,{provider:'kiro'}))[0].text.includes(largePath));
 assert.ok(largeBlocks[0].text.includes(largePath));assert.ok(largeBlocks[0].text.length<500);
 const videoPath=path.join(cwd,'large-video.mp4');const video=await fs.open(videoPath,'w');await video.truncate(200*1024*1024);await video.close();
 const videoRef=await addFile(entry,home,{path:'large-video.mp4'});
 assert.ok((await promptBlocks(videoRef.token,entry,{}))[0].text.includes(videoPath));
 const videoPreview = await previewFile(entry,videoRef.token);
 assert.equal(videoPreview.kind,'video');assert.equal(videoPreview.size,200*1024*1024);assert.equal(videoPreview.data,undefined,'large media previews return metadata without loading the file');
 const native=await promptBlocks(`⟦路径:${encodeURIComponent(videoPath)}⟧`,entry,{});
 assert.ok(native[0].text.includes(videoPath));assert.ok(native[0].text.length<500);
 const directory='C:\\Projects\\示例目录';
 const directoryBlocks=await promptBlocks(`before ⟦目录:${encodeURIComponent(directory)}⟧ after`,entry,{});
 assert.deepEqual(directoryBlocks.map(b=>b.type),['text','text','text']);
 assert.ok(directoryBlocks[1].text.includes(JSON.stringify(referencePath(directory))));
 assert.equal(directoryBlocks[2].text,' after');
 const text=`before ${local.token} middle ${png.token} after ${upload.token} end`;
 const blocks=await promptBlocks(text,entry,{image:true,embeddedContext:true});
 assert.deepEqual(blocks.map(b=>b.type),['text','text','text','text','image','text','resource','text']);
 assert.ok(blocks[1].text.includes(path.join(cwd,'hello world.txt')));
 assert.ok(!blocks[1].text.includes('本地文件内容'));
 for (const [index, token] of [[6, upload.token]]) {
   const ref = entry.files[token];
   assert.ok(blocks[index].resource.text.includes(`name=${JSON.stringify(ref.name)}`));
   assert.ok(blocks[index].resource.text.includes(`path=${JSON.stringify(ref.path)}`));
 }
 assert.ok(blocks[3].text.includes(JSON.stringify(entry.files[png.token].path)));
 await fs.access(entry.files[png.token].path);
 assert.equal(blocks[4].data, await fs.readFile(entry.files[png.token].path, 'base64'));
 const codex=codexInput(blocks); assert.equal(codex[4].type,'image');assert.ok(codex[4].url.startsWith('data:image/png;base64,'));
 for (const index of [6]) assert.equal(codex[index].text, blocks[index].resource.text);
 assert.ok(codex[3].text.includes(JSON.stringify(entry.files[png.token].path)));
 const fallback = await promptBlocks(upload.token, entry, {});
 assert.ok(fallback[0].text.includes(`path=${JSON.stringify(entry.files[upload.token].path)}`));
 assert.match(fallback[0].text, /# attachment/);
 assert.equal(codex[0].text,'before '); assert.equal(codex.at(-1).text,' end');
 assert.match((await promptBlocks(local.token,entry,{}))[0].text, /本地文件：/);
 await assert.rejects(promptBlocks(png.token,entry,{image:false}),/未声明支持图片/);
 assert.ok((await promptBlocks(local.token,{cwd,files:{}},{}))[0].text.includes(cwd));
 await assert.rejects(addFile(entry,home,{name:'bad.png',data:Buffer.from('wrong').toString('base64')}),/图片格式/);
 const binary=await addFile(entry,home,{name:'bad.bin',data:'AA=='});
 assert.match((await promptBlocks(binary.token,entry,{}))[0].text,/本地文件/);
 // Deleted local files/uploads and missing migrated history references degrade in place.
 const gone = await addFile(entry,home,{name:'deleted.txt',data:Buffer.from('gone').toString('base64')});
 await fs.unlink(entry.files[gone.token].path);
 const localPath=path.join(cwd,'hello world.txt'); await fs.unlink(localPath);
 const missing=await promptBlocks(`before ${local.token} between ${gone.token} after`,entry,{});
 assert.equal(missing[0].text,'before '); assert.equal(missing.at(-1).text,' after');
 assert.equal(missing.filter(b=>b.text?.includes('文件不可用')).length,1);
 assert.ok(!entry.files[local.token]);
 await fs.writeFile(localPath,'restored');
 assert.ok((await promptBlocks(local.token,entry,{}))[0].text.includes(localPath));
 delete entry.files[gone.token];
 const outside=path.join(home,'outside.txt');await fs.writeFile(outside,'secret');await fs.symlink(outside,path.join(cwd,'link.txt'));
 await assert.rejects(localFile(cwd,'link.txt'),/会话目录/);
 const restored=JSON.parse(JSON.stringify(entry));assert.equal((await promptBlocks(upload.token,restored,{}))[0].type,'text');
 // Cache cleanup must not delete attachments, including externally copied/unreferenced files.
 const abandoned = await addFile(entry,home,{name:'unused.txt',data:Buffer.from('unused').toString('base64')});
 const queued = await addFile(entry,home,{name:'queued.txt',data:Buffer.from('queued').toString('base64')});
 entry.events=[{text:[binary.token,upload.token,generic.token,long.token,html.token].join(' ')}]; entry.workState={draft:png.token,queue:[{text:queued.token}]};
 const old=new Date(Date.now()-2*86400000);
 for(const ref of Object.values(entry.files)) if(!ref.local) await fs.utimes(ref.path,old,old);
 const recent=await addFile(entry,home,{name:'recent.txt',data:Buffer.from('recent').toString('base64')});
 const abandonedPath=entry.files[abandoned.token].path;
 const result=collectAttachments(home,[entry]);assert.equal(result.cleaned,0);
 await fs.stat(abandonedPath);
 await fs.stat(entry.files[recent.token].path);
 assert.ok(entry.files[abandoned.token]);
 for(const token of [upload.token,png.token,queued.token]) await fs.stat(entry.files[token].path);
 await fs.stat(path.join(cwd,'hello world.txt'));
 assert.equal(collectAttachments(home,[entry]).cleaned,0);
 console.log('PASS: ordered text/image inputs, Codex conversion, persisted tokens, local search, capability checks, binary rejection and symlink boundaries');
} finally {await fs.rm(home,{recursive:true,force:true});}

if (process.platform === 'linux') {
 const previousDistro = process.env.WSL_DISTRO_NAME;
 try {
  process.env.WSL_DISTRO_NAME = 'Ubuntu';
  assert.equal(referencePath(String.raw`\\wsl.localhost\Ubuntu\home\user\file.txt`), '/home/user/file.txt');
  assert.equal(referencePath(String.raw`\\?\UNC\wsl$\Ubuntu\home\user`), '/home/user');
  assert.equal(referencePath(String.raw`C:\Users\file.txt`), '/mnt/c/Users/file.txt');
  const other = String.raw`\\wsl$\Debian\home\user`;
  assert.equal(referencePath(other), other);
 } finally {
  if (previousDistro === undefined) delete process.env.WSL_DISTRO_NAME;
  else process.env.WSL_DISTRO_NAME = previousDistro;
 }
}
