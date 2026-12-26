import { attachmentToken } from '../../../shared/contracts/attachment.js';
import { registerAttachment, attachmentDirectory, resolveAttachment, listAttachments, deleteAttachments } from './attachment-library.mjs';
import { readFlowInstruction } from '../../../shared/contracts/flow-instruction.js';
import { readCites, citeInstructions } from '../../../shared/contracts/flow-cites.js';
import { attachmentAdapter, attachmentMode, PATH_FALLBACK_UPLOAD_BYTES } from '../../../shared/policies/attachment-adapters/index.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
export function referencePath(value) {
  if (process.platform === 'linux' && process.env.WSL_DISTRO_NAME) {
    value = String(value);
    if (/^[a-z]:[\\/]/i.test(value)) return '/mnt/' + value[0].toLowerCase() + value.slice(2).replaceAll('\\', '/');
    // Electron reports dropped WSL files as UNC paths. Some Windows APIs add
    // the extended-path prefix, so normalize that before matching the distro.
    const uncPath = value.replace(/^\\\\\?\\UNC\\/i, '\\\\');
    const unc = uncPath.match(/^(?:\\\\|\/\/)wsl(?:\.localhost|\$)[\\/]([^\\/]+)(?:[\\/](.*))?$/i);
    if (unc && unc[1].toLowerCase() === process.env.WSL_DISTRO_NAME.toLowerCase()) {
      return unc[2] ? '/' + unc[2].replaceAll('\\', '/').replace(/^\/+/, '') : '/';
    }
  }
  return value;
}
function pathBlock(file, name, size) {
  return {type:'text',text:`\n[本地文件：${JSON.stringify(name)}；路径：${JSON.stringify(file)}${size == null ? '' : `；大小：${size} B`}。请按需使用本地工具重新读取当前原件，勿沿用同路径的历史内容；视频/音频请使用可用的媒体工具处理，未附带文件内容。]\n`};
}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const FILE_LIMIT = attachmentAdapter().uploadBytes;
const images = { '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp', '.gif':'image/gif' };
const skipped = new Set(['.git','node_modules','.venv','vendor','.next','dist']);
export async function localFile(cwd, name) {
  const root = await fs.realpath(cwd), file = await fs.realpath(path.resolve(root, name));
  const rel = path.relative(root, file);
  if (rel.startsWith('..' + path.sep) || rel === '..' || path.isAbsolute(rel)) throw new Error('文件必须位于当前会话目录');
  const stat = await fs.stat(file);
  if (!stat.isFile()) throw new Error('请选择普通文件');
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
export async function addFile(entry, root, data, provider) {
  // Older desktop clients also ask about files outside the workspace.
  if (data.nativePath != null) {
    const file = referencePath(String(data.nativePath));
    if (!path.isAbsolute(file) || file.includes('\0')) throw new Error('请提供原件的完整路径');
    return { token: `⟦路径:${encodeURIComponent(file)}⟧`, name: path.basename(file) };
  }
  if (data.path != null) {
    const file = await localFile(entry.cwd, String(data.path));
    return { token: `⟦路径:${encodeURIComponent(file)}⟧`, name: path.basename(file) };
  }
  const name = path.basename(String(data.name || 'file')).replace(/[\r\n⟦⟧:]/g,'_');
  const ext = path.extname(name).toLowerCase();
  let hash = data.hash, bytes;
  if (hash != null && (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash))) throw new Error('附件哈希无效');
  if (data.source === 'clipboard-image' && (!hash || !images[ext])) throw new Error('剪贴板图片缺少有效格式或内容哈希');
  if (data.data != null) {
    if (typeof data.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(data.data)) throw new Error('文件编码无效');
    bytes = Buffer.from(data.data, 'base64');
    if (bytes.length > FILE_LIMIT) throw new Error('大文件请直接引用本机路径，不上传或复制');
    const actual = sha256(bytes);
    if (hash && hash !== actual) throw new Error('附件哈希校验失败');
    hash = actual;
  }
  if (hash) {
    for (const [token, ref] of Object.entries(entry.files || {})) {
      if (ref.local || path.extname(ref.name).toLowerCase() !== ext) continue;
      if (ref.hash && ref.hash !== hash) continue;
      try {
        // Stored hashes only narrow the search. The user can edit a library file.
        const stat = await fs.lstat(ref.path);
        if (!stat.isFile() || stat.size > FILE_LIMIT || (bytes && stat.size !== bytes.length)) continue;
        const current = sha256(await fs.readFile(ref.path));
        ref.hash ??= current;
        if (current !== hash) continue;
        registerAttachment(root, ref, entry.sessionId, token);
        return { token: attachmentToken(ref.path, ref.name), name: ref.name, reused: true };
      } catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error; }
    }
  }
  if (!bytes) return { missing: true };
  if (attachmentMode(provider,{name,size:bytes.length}) === 'path' && bytes.length > PATH_FALLBACK_UPLOAD_BYTES) throw new Error('该文件应直接引用本机路径，不上传或复制');
  const dir = attachmentDirectory(root);
  const file = path.join(dir, randomUUID() + ext);
  await fs.writeFile(file, bytes, { mode: 0o600, flag: 'wx' });
  // Validate before exposing a token; unsupported binary files never become prompts.
  try { await fileBlock(file, name, {provider}); } catch(error) { await fs.rm(file,{force:true}); throw error; }
  entry.files ||= {};
  const token = attachmentToken(file, name);
  entry.files[token] = { path:file, name, local:false, hash };
  registerAttachment(root, entry.files[token], entry.sessionId);
  return { token, name };
}
// Preview reads only a bounded amount; path attachments stay references (never copied).
export async function previewFile(entry, token) {
  let ref = resolveAttachment(token) || entry.files?.[token], file;
  if (!ref && token.startsWith('⟦路径:') && token.endsWith('⟧')) {
    let target;
    try { target = referencePath(decodeURIComponent(token.slice(4,-1))); }
    catch { return {kind:'none'}; }
    if (!target || target.includes('\0')) return {kind:'none'};
    if (!path.isAbsolute(target)) target = path.resolve(entry.cwd, target);
    ref = {name:path.basename(target)};
    file = target;
  } else if (ref) {
    file = ref.local ? await localFile(entry.cwd, path.relative(entry.cwd, ref.path)) : ref.path;
  } else return {kind:'none'};
  let stat;
  try { stat = await fs.stat(file); }
  catch(error) { if (['ENOENT','ENOTDIR','EACCES','EPERM'].includes(error.code)) return {kind:'none'}; throw error; }
  if (!stat.isFile()) return { kind: 'none' };
  const ext = path.extname(ref.name).toLowerCase();
  const media = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.flac': 'audio/flac' }[ext];
  if (media) return { kind: media.split('/')[0], name: ref.name, path: file, size: stat.size, mime: media };
  if (images[ext]) {
    if (stat.size > FILE_LIMIT) return {kind:'none'};
    const block = await fileBlock(file, ref.name, {});
    if (block.type !== 'image') return {kind:'none'};
    return { kind: 'image', name: ref.name, path: file, size: stat.size, mime: block.mimeType, data: block.data };
  }
  // Never render active documents or arbitrary binaries; plain text is escaped by the UI.
  if (!/\.(txt|md|markdown|log|rst|js|mjs|cjs|ts|tsx|jsx|py|rs|go|java|c|cpp|h|css|html|sh|sql|vue|svelte|json|yaml|yml|toml|xml|ini|csv|svg)$/i.test(ref.name)) return { kind: 'none' };
  const handle = await fs.open(file, 'r');
  try {
    const buffer = Buffer.alloc(stat.size <= 256 * 1024 ? stat.size : 8192);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const digest = bytesRead === stat.size ? sha256(buffer) : undefined;
    const head = buffer.subarray(0, Math.min(bytesRead, 8192));
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: stat.size > head.length }); }
    catch { return { kind: 'none' }; }
    if (text.includes('\0')) return { kind: 'none' };
    const lines = text.split(/\r?\n/), snippet = lines.slice(0, 8).map(line => line.slice(0, 160)).join('\n').slice(0, 1000);
    return { kind: 'text', name: ref.name, path: file, size: stat.size, text: snippet, sha256: digest, truncated: stat.size > head.length || lines.length > 8 || lines.some(line => line.length > 160) || snippet.length < text.length };
  } finally { await handle.close(); }
}
async function fileBlock(file, name, caps) {
  const stat = await fs.stat(file);
  if (attachmentMode(caps.provider,{name,size:stat.size}) === 'path') return pathBlock(file,name,stat.size);
  const bytes = await fs.readFile(file);
  if (bytes.length > FILE_LIMIT) throw new Error('文件须小于 10 MB');
  const mime = images[path.extname(file).toLowerCase()];
  if (mime) {
    const valid = mime === 'image/png' ? bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) : mime === 'image/jpeg' ? bytes[0]===255 && bytes[1]===216 : mime === 'image/gif' ? /^GIF8[79]a/.test(bytes.subarray(0,6).toString()) : bytes.subarray(0,4).toString()==='RIFF' && bytes.subarray(8,12).toString()==='WEBP';
    if (!valid) throw new Error('图片格式与文件内容不符');
    return {type:'image',data:bytes.toString('base64'),mimeType:mime};
  }
  let text; try { text = new TextDecoder('utf-8',{fatal:true}).decode(bytes); } catch { return pathBlock(file,name,stat.size); }
  if (text.includes('\0')) return pathBlock(file,name,stat.size);
  const uri = pathToFileURL(file).href;
  // Keep identity inside the content too: providers may flatten resource blocks to text.
  const content = `\n<file name=${JSON.stringify(name)} path=${JSON.stringify(file)} uri=${JSON.stringify(uri)}>\n${text}\n</file>\n`;
  return caps.embeddedContext ? {type:'resource',resource:{uri,mimeType:'text/plain',text:content}} : {type:'text',text:content};
}
export async function promptBlocks(text, entry, caps = {}) {
  // Budget belongs to this outgoing interaction, never to the session or its file map.
  const policy=attachmentAdapter(caps.provider); let imageCount=0;
  const blocks = []; let offset = 0, count = 0, total = 0;
  for (const match of text.matchAll(/⟦[^⟧]+⟧/g)) {
    if (match.index > offset) blocks.push({type:'text',text:text.slice(offset,match.index)});
    if (match[0].startsWith('⟦框图指令:')) {
      blocks.push({ type: 'text', text: readFlowInstruction(match[0].slice(6, -1)).text });
      offset = match.index + match[0].length; continue;
    }
    if (match[0].startsWith('⟦框图修改:')) {
      blocks.push({ type: 'text', text: citeInstructions(readCites(match[0].slice(6, -1))) });
      offset = match.index + match[0].length; continue;
    }
    if (match[0].startsWith('⟦目录:') || match[0].startsWith('⟦路径:')) {
      try {
        const target = referencePath(decodeURIComponent(match[0].slice(4, -1)));
        blocks.push(match[0].startsWith('⟦目录:') ? {type:'text',text:`\n[目录路径：${JSON.stringify(target)}]\n`} : pathBlock(target, target.split(/[\\/]/).pop()));
        offset = match.index + match[0].length;
        continue;
      } catch { /* Invalid directory references use the ordinary unavailable fallback. */ }
    }
    if (++count > policy.maxMappedFiles) throw new Error(`单条消息最多添加 ${policy.maxMappedFiles} 个文件`);
    const ref = resolveAttachment(match[0]) || entry.files?.[match[0]];
    let block;
    try {
      if (ref) {
        const file = ref.local ? await localFile(entry.cwd,path.relative(entry.cwd,ref.path)) : ref.path;
        // Once the adapter's image budget is used, retain the file for tool access
        // without reading or encoding another image into the request.
        block = ref.local ? pathBlock(file, ref.name, (await fs.stat(file)).size) : imageCount >= policy.maxImages && images[path.extname(ref.name).toLowerCase()]
          ? pathBlock(file, ref.name, (await fs.stat(file)).size)
          : await fileBlock(file,ref.name,caps);
      }
    } catch (error) {
      // Deleted references must not prevent sending or replaying migrated history.
      // Permission, boundary, format and size errors still require attention.
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    }
    block ||= {type:'text',text:`\n[文件不可用：${ref?.name || match[0]}；文件已删除或引用已失效，未附带文件内容]\n`};
    if (block.type === 'image') imageCount++;
    if (block.type === 'image' && caps.image === false) throw new Error('当前 CLI 未声明支持图片');
    total += JSON.stringify(block).length;
    if (total > policy.expandedPromptBytes) throw new Error('单条消息附件总量过大，请分开发送');
    // Vision receives the bytes; file tools also need the real attachment location.
    if (block.type === 'image') blocks.push({ type: 'text', text: `\n[图片附件：${JSON.stringify(ref.name)}；磁盘路径：${JSON.stringify(ref.path)}；图片内容随附于下一图片块。]\n` });
    blocks.push(block); offset = match.index + match[0].length;
  }
  if (offset < text.length) blocks.push({type:'text',text:text.slice(offset)});
  return blocks;
}

// Kept for older callers: cache cleanup never owns attachment deletion.
export function collectAttachments(data, entries = [], now = Date.now(), hours = 72) {
  const rows = [...entries];
  const paths = listAttachments(data, rows)
    .filter(row => !row.references.length && Number.isFinite(Date.parse(row.createdAt)) && now - Date.parse(row.createdAt) > hours * 60 * 60 * 1000)
    .map(row => row.path);
  return paths.length ? deleteAttachments(data, paths, rows, true) : { cleaned: 0, bytes: 0, errors: [] };
}
