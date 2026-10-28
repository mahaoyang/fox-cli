import fs from 'node:fs/promises';
import syncFs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
export const FILE_LIMIT = 10 * 1024 * 1024;
const images = { '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp', '.gif':'image/gif' };
const skipped = new Set(['.git','node_modules','.venv','vendor','.next','dist']);
export async function localFile(cwd, name) {
  const root = await fs.realpath(cwd), file = await fs.realpath(path.resolve(root, name));
  const rel = path.relative(root, file);
  if (rel.startsWith('..' + path.sep) || rel === '..' || path.isAbsolute(rel)) throw new Error('文件必须位于当前会话目录');
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size > FILE_LIMIT) throw new Error('文件须小于 10 MB');
  return file;
}
export async function searchFiles(cwd, query = '') {
  const root = await fs.realpath(cwd), found = [], dirs = ['']; let count = 0;
  while (dirs.length && count < 5000) {
    const dir = dirs.shift();
    let entries; try { entries = await fs.readdir(path.join(root, dir), { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (++count > 5000) break;
      const name = path.join(dir, e.name);
      if (e.isDirectory() && !skipped.has(e.name) && dirs.length < 1000) dirs.push(name);
      else if (e.isFile() && name.toLowerCase().includes(query.toLowerCase())) found.push(name);
    }
  }
  return { files: found.sort((a,b) => a.length - b.length || a.localeCompare(b)).slice(0,40), truncated: count >= 5000 };
}
export async function addFile(entry, home, data) {
  const key = randomUUID(); let file, name;
  if (data.path != null) { file = await localFile(entry.cwd, String(data.path)); name = path.relative(entry.cwd, file); }
  else {
    name = path.basename(String(data.name || 'file')).replace(/[\r\n⟦⟧:]/g,'_');
    const encoded = String(data.data || '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw new Error('文件编码无效');
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length > FILE_LIMIT) throw new Error('文件须小于 10 MB');
    const dir = path.join(home, 'attachments', encodeURIComponent(entry.sessionId).replace(/\./g,'%2E')); await fs.mkdir(dir,{recursive:true,mode:0o700});
    file = path.join(dir, key + path.extname(name)); await fs.writeFile(file,bytes,{mode:0o600});
  }
  // Validate before exposing a token; unsupported binary files never become prompts.
  try { await fileBlock(file, name, {}); } catch(error) { if (data.path == null) await fs.rm(file,{force:true}); throw error; }
  entry.files ||= {};
  const label = path.basename(name).replace(/[⟦⟧]/g,'_');
  let token = `⟦${label}⟧`, n = 2;
  while (entry.files[token]) token = `⟦${label} (${n++})⟧`;
  entry.files[token] = { path:file, name, local:data.path != null };
  return { token, name };
}
async function fileBlock(file, name, caps) {
  const stat = await fs.stat(file); if (stat.size > FILE_LIMIT) throw new Error('文件须小于 10 MB');
  const bytes = await fs.readFile(file);
  if (bytes.length > FILE_LIMIT) throw new Error('文件须小于 10 MB');
  const mime = images[path.extname(file).toLowerCase()];
  if (mime) {
    const valid = mime === 'image/png' ? bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) : mime === 'image/jpeg' ? bytes[0]===255 && bytes[1]===216 : mime === 'image/gif' ? /^GIF8[79]a/.test(bytes.subarray(0,6).toString()) : bytes.subarray(0,4).toString()==='RIFF' && bytes.subarray(8,12).toString()==='WEBP';
    if (!valid) throw new Error('图片格式与文件内容不符');
    return {type:'image',data:bytes.toString('base64'),mimeType:mime};
  }
  let text; try { text = new TextDecoder('utf-8',{fatal:true}).decode(bytes); } catch { throw new Error('仅支持 UTF-8 文本及 PNG/JPEG/WebP/GIF 图片'); }
  if (text.includes('\0')) throw new Error('不支持此二进制文件');
  const uri = pathToFileURL(file).href;
  // Keep identity inside the content too: providers may flatten resource blocks to text.
  const content = `\n<file name=${JSON.stringify(name)} path=${JSON.stringify(file)} uri=${JSON.stringify(uri)}>\n${text}\n</file>\n`;
  return caps.embeddedContext ? {type:'resource',resource:{uri,mimeType:'text/plain',text:content}} : {type:'text',text:content};
}
export async function promptBlocks(text, entry, caps = {}) {
  const blocks = []; let offset = 0, count = 0, total = 0;
  for (const match of text.matchAll(/⟦[^⟧]+⟧/g)) {
    if (match.index > offset) blocks.push({type:'text',text:text.slice(offset,match.index)});
    if (++count > 20) throw new Error('单条消息最多添加 20 个文件');
    const ref = entry.files?.[match[0]];
    let block;
    try {
      if (ref) {
        const file = ref.local ? await localFile(entry.cwd,path.relative(entry.cwd,ref.path)) : ref.path;
        block = await fileBlock(file,ref.name,caps);
      }
    } catch (error) {
      // Deleted references must not prevent sending or replaying migrated history.
      // Permission, boundary, format and size errors still require attention.
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    }
    block ||= {type:'text',text:`\n[文件不可用：${ref?.name || match[0]}；文件已删除或引用已失效，未附带文件内容]\n`};
    if (block.type === 'image' && caps.image === false) throw new Error('当前 CLI 未声明支持图片');
    total += JSON.stringify(block).length;
    if (total > 30 * 1024 * 1024) throw new Error('单条消息附件总量过大，请分开发送');
    // Vision receives the bytes; file tools also need the real attachment location.
    if (block.type === 'image') blocks.push({ type: 'text', text: `\n[图片附件：${JSON.stringify(ref.name)}；磁盘路径：${JSON.stringify(ref.path)}；图片内容随附于下一图片块。]\n` });
    blocks.push(block); offset = match.index + match[0].length;
  }
  if (offset < text.length) blocks.push({type:'text',text:text.slice(offset)});
  return blocks;
}

// A grace period protects uploads whose draft has not reached the server yet.
// Never scan local references or follow replaced attachment directories.
export function collectAttachments(home, entries, now = Date.now()) {
  const root = path.join(home, 'attachments');
  const result = { cleaned: 0, bytes: 0, errors: [] };
  if (!syncFs.existsSync(root)) return result;
  if (syncFs.lstatSync(root).isSymbolicLink() || syncFs.realpathSync(root) !== path.resolve(root)) throw new Error('附件目录路径已改变，未清理');
  const sessions = new Map([...entries].map(entry => [encodeURIComponent(entry.sessionId).replace(/\./g,'%2E'), entry]));
  for (const dir of syncFs.readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.isSymbolicLink()) continue;
    const entry = sessions.get(dir.name), folder = path.join(root, dir.name);
    const text = JSON.stringify({ events: entry?.events, workState: entry?.workState, session: entry?.session });
    const referenced = new Set();
    for (const [token, ref] of Object.entries(entry?.files || {})) {
      if (text.includes(JSON.stringify(token).slice(1, -1)) && !ref.local) referenced.add(path.resolve(ref.path));
    }
    for (const file of syncFs.readdirSync(folder, { withFileTypes: true })) {
      if (!file.isFile() || file.isSymbolicLink()) continue;
      const target = path.join(folder, file.name);
      try {
        const stat = syncFs.statSync(target);
        if (referenced.has(target) || now - stat.mtimeMs < 86400000) continue;
        syncFs.unlinkSync(target); result.cleaned++; result.bytes += stat.size;
        if (entry?.files) for (const [token, ref] of Object.entries(entry.files)) {
          if (!ref.local && path.resolve(ref.path) === target) delete entry.files[token];
        }
      } catch (error) { result.errors.push(error.message); }
    }
    if (!syncFs.readdirSync(folder).length) syncFs.rmdirSync(folder);
  }
  return result;
}
