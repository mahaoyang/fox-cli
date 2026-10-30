import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { updateMetadata } from '../shared/policies/providers.js';
import { transferReferences } from './application/sessions/transfer-references.mjs';
import { buildTransferContext, preparePendingTransfer } from './application/sessions/transfer-context.mjs';

// Compatibility helper: callers needing status use transferContextPlan.
export function continuationContext(entry) { return buildTransferContext(entry).context; }
export async function transferContext(entry, home, provider) { return (await transferContextPlan(entry, home, provider)).context; }
// Read only this profile's matching rollout. Never copy native/encrypted compaction
// state into another provider, and never interpret developer instructions as a summary.
export async function transferContextPlan(entry, home, provider, references) {
  references ||= await transferReferences(entry);
  entry = { ...entry };
  preparePendingTransfer(entry, references);
  if (provider !== 'codex') return buildTransferContext(entry, {references});
  const sid = entry.session?.nativeSessionId || entry.sessionId;
  let file;
  async function find(dir) {
    for (const row of await fs.readdir(dir, { withFileTypes: true })) {
      if (file) return;
      if (row.isDirectory()) await find(path.join(dir, row.name));
      else if (row.isFile() && row.name.endsWith('-' + sid + '.jsonl')) file = path.join(dir, row.name);
    }
  }
  try { await find(path.join(home, '.codex', 'sessions')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!file) return buildTransferContext(entry, {references});
  let summary = '', compacted = false, events = [], sequence = 0;
  const stream = createReadStream(file, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      let record; try { record = JSON.parse(line); } catch { continue; }
      if (record.type === 'compacted') {
        compacted = true; summary = typeof record.payload?.message === 'string' ? record.payload.message : ''; events = [];
      } else if (record.type === 'response_item') {
        const item = record.payload;
        if (item?.type !== 'message' || !['user', 'assistant'].includes(item.role)) continue;
        const text = (item.content || []).filter(c => ['input_text', 'output_text'].includes(c.type)).map(c => c.text || '').join('\n');
        if (text) events.push({ sessionUpdate: item.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk', messageId: item.id || String(sequence++), content: { type: 'text', text: text }, replace: true });
        if (events.length > 16) events.shift();
      }
    }
  } finally { lines.close(); stream.destroy(); }
  if (!compacted) return buildTransferContext(entry, {references});
  let boundary;
  for (const [index, packet] of (entry.events || []).entries()) {
    if (!packet.historyOnly && updateMetadata(packet.update || packet).kind === 'summarization_completed') boundary = index + 1;
  }
  // App messages retain original user wording and attachment tokens. Prefer
  // them when a known compact boundary exists, rather than re-reading embedded
  // file bodies from the native prompt representation.
  const portable = boundary !== undefined
    ? { ...entry, transferCheckpoint: undefined, transferSeed: { summary, messages: [], eventIndex: boundary, opaqueCompact: !summary } }
    : { events, transferCheckpoint: summary ? { summary, eventIndex: 0 } : undefined };
  const plan = buildTransferContext(portable, { opaqueCompact: !summary, references });
  plan.info.historyEvents = entry.events?.length || 0;
  plan.seed.eventIndex = entry.events?.length || 0;
  return plan;
}
// Directory and attachment moves are reversible and never fall back to copying.
export async function moveTransferFiles(entry, sourceHome, targetHome, cwd) {
  const inside = (root, file) => { const relative = path.relative(root, file); return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)); };
  const sourceRoot = await fs.realpath(entry.cwd);
  if (inside(sourceRoot, path.resolve(cwd))) throw new Error('目标目录位于源目录内，无法安全迁移');
  if ((await fs.lstat(entry.cwd)).isSymbolicLink()) throw new Error('会话根目录为符号链接，无法安全迁移');
  const sourceAttachments = path.join(sourceHome, 'attachments', encodeURIComponent(entry.sessionId).replace(/\./g, '%2E'));
  const files = structuredClone(entry.files || {});
  for (const file of Object.values(files)) {
    if (typeof file.path !== 'string' || !file.path) continue;
    if (!inside(file.local ? entry.cwd : sourceAttachments, file.path)) throw new Error('附件路径不属于当前会话，请移除后重试');
  }
  let moved = false, attachmentTarget;
  const rename = async (source, target) => {
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    try { await fs.rename(source, target); }
    catch (error) {
      if (error.code === 'EXDEV') throw new Error('源目录与目标目录不在同一磁盘，无法直接移动；迁移未完成，源文件保留');
      throw error;
    }
  };
  await rename(entry.cwd, cwd); moved = true;
  return {
    moved,
    async finalize(sessionId) {
      const targetAttachments = path.join(targetHome, 'attachments', encodeURIComponent(sessionId).replace(/\./g, '%2E'));
      if (await fs.lstat(sourceAttachments).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; })) {
        await rename(sourceAttachments, targetAttachments); attachmentTarget = targetAttachments;
      }
      for (const file of Object.values(files)) if (typeof file.path === 'string' && file.path) file.path = path.join(file.local ? cwd : targetAttachments, path.relative(file.local ? entry.cwd : sourceAttachments, file.path));
      return files;
    },
    async rollback() {
      if (attachmentTarget) { await rename(attachmentTarget, sourceAttachments); attachmentTarget = undefined; }
      if (moved) { await rename(cwd, entry.cwd); moved = false; }
    }
  };
}
