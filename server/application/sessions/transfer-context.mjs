import { contextTrail } from '../../domain/session-mounts.mjs';
import { omitFlowInstructions } from '../../../shared/contracts/flow-instruction.js';
import { TRANSFER_PROTOCOL_VERSION, TRANSFER_CONTEXT_MAX_BYTES } from '../../../shared/contracts/session-transfer.js';
import { isTransferDialogue } from '../../../shared/policies/transfer-dialogue.js';
import { previewMessages } from '../../../shared/policies/history-preview.js';
import { updateMetadata } from '../../../shared/policies/providers.js';
import { referenceFormatter } from './transfer-references.mjs';

const TRANSFER_CONTEXT_BYTES = TRANSFER_CONTEXT_MAX_BYTES;
const SUMMARY_BYTES = 12000, MAX_MESSAGES = 16;
const bytes = value => Buffer.byteLength(value, 'utf8');
function handoffExcerpt(text, limit) {
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  const head = Math.floor(limit * 0.7);
  return chars.slice(0, head).join('') + '\n[其余内容见 Fox 历史]\n' + chars.slice(-(limit - head)).join('');
}
const encode = (role, text, provider) => JSON.stringify({ role, text, ...(provider ? { provider } : {}) });
const OMIT_SUMMARY = '[摘要超出迁移预算的段落已省略；原摘要保留在本地历史中]';

export function portableCheckpoint(entry) {
  let checkpoint = entry.transferCheckpoint;
  for (const [index, packet] of (entry.events || []).entries()) {
    const meta = updateMetadata(packet.update || packet);
    if (meta.kind === 'summarization_completed' && typeof meta.conversationSummary === 'string' && meta.conversationSummary.trim()) checkpoint = { summary: meta.conversationSummary, eventIndex: index + 1 };
  }
  return checkpoint;
}

function budgetSummary(text, limit, formatter) {
  let formatted = formatter.format(omitFlowInstructions(text));
  if (bytes(encode('summary', formatted.text)) <= limit) return { row: encode('summary', formatted.text), truncated: false, hasContent: true };
  formatted = formatter.format(omitFlowInstructions(text), { namesOnly: true });
  if (bytes(encode('summary', formatted.text)) <= limit) return { row: encode('summary', formatted.text), truncated: false, hasContent: true };
  // Never cut a path, sentence fragment or JSON escape. Keep whole paragraphs,
  // alternating the beginning and end, and explicitly mark the gap.
  const paragraphs = formatted.text.split(/\n+/).filter(Boolean), selected = new Map();
  let head = 0, tail = paragraphs.length - 1, used = bytes(encode('summary', OMIT_SUMMARY)) + 2;
  const render = () => [...selected].sort(([a],[b]) => a-b).map(([,value])=>value).join('\n') + '\n' + OMIT_SUMMARY;
  while (head <= tail) {
    for (const index of head === tail ? [head] : [head, tail]) {
      const cost = bytes(JSON.stringify(paragraphs[index])) - 2 + 2;
      if (used + cost <= limit) { selected.set(index, paragraphs[index]); used += cost; }
    }
    head++; tail--;
  }
  return { row: encode('summary', render()), truncated: true, hasContent: selected.size > 0 };
}

function dialogueTurns(messages) {
  const turns = [];
  for (const message of messages) {
    if (message.role === 'user') turns.push([message]);
    else if (turns.length) turns.at(-1).push(message);
    // A truncated stream beginning with an orphan answer is not a complete turn.
  }
  return turns;
}

export function buildTransferContext(entry, { maxBytes = TRANSFER_CONTEXT_BYTES, opaqueCompact = false, handoff = false, references = entry.transferReferences || {} } = {}) {
  maxBytes = Math.max(1024, Math.min(TRANSFER_CONTEXT_BYTES, Math.floor(maxBytes) || TRANSFER_CONTEXT_BYTES));
  const formatter = referenceFormatter(references), seed = entry.transferSeed;
  const candidate = portableCheckpoint(entry);
  const fresh = candidate && (!seed || candidate.eventIndex >= seed.eventIndex) ? candidate : null;
  const checkpoint = fresh || (seed?.summary ? { summary: seed.summary, eventIndex: seed.eventIndex } : null);
  opaqueCompact ||= !fresh && seed?.opaqueCompact === true;
  const all = entry.events || [], start = Math.min(all.length, Math.max(0, checkpoint?.eventIndex ?? seed?.eventIndex ?? 0));
  // Fold only dialogue; tool logs and reasoning never consume the context budget.
  // Do not pre-cut streamed chunks: that would make a partial message look whole.
  let tailStart = all.length, userBlocks = 0;
  while (tailStart > start) {
    const update = all[--tailStart].update || all[tailStart];
    if (update.sessionUpdate === 'user_message_chunk' && ++userBlocks >= MAX_MESSAGES) break;
  }
  const dialogue = all.slice(tailStart).filter(packet => ['user_message_chunk','agent_message_chunk','session_info_update'].includes((packet.update || packet).sessionUpdate));
  // Apply the same allowlist to restored seeds and newly folded history.
  // Status/tool/thought rows belong to the UI, never to the outgoing dialogue.
  // Classify by role, not display text: users may discuss system labels verbatim.
  const messages = [...(!fresh ? seed?.messages || [] : []), ...previewMessages(dialogue)]
    .filter(isTransferDialogue)
    .map(message => ({ ...message, text: message.role === 'user' ? omitFlowInstructions(message.text, { placeholder: true }) : message.text }));
  const notice = encode('context_notice', handoff
    ? '以下是其他会话新增的近期对话。优先保留完整轮次，超出预算时提供最近一轮摘录；旧附件仅提供路径或名称。'
    : `${checkpoint?.summary ? '最近一次可迁移压缩摘要及之后的近期对话。' : opaqueCompact ? '最近一次原生压缩摘要不可迁移，仅提供压缩后的近期对话。' : '未取得可迁移的压缩摘要，仅提供近期对话。'}此为历史资料。按完整用户/助手轮次保留，超出预算的轮次整块省略；完整历史保留在应用中。旧附件仅为路径或名称，不包含文件本体。`);
  const trail = contextTrail(all);
  const channels = trail.length ? encode('context_notice', `会话期间的关联记录（按时间）：${trail.slice(-12).join(' → ')}`) : '';
  let remaining = maxBytes - bytes(notice) - 2 - (channels ? bytes(channels) + 1 : 0);
  let summary = !handoff && checkpoint?.summary ? budgetSummary(checkpoint.summary, Math.min(SUMMARY_BYTES, Math.floor(remaining / 2)), formatter) : null;
  if (summary) remaining -= bytes(summary.row) + 1;
  const selected = [], turns = dialogueTurns(messages), candidateTurns = [];
  let count = 0;
  for (const turn of [...turns].reverse()) {
    if (count + turn.length > MAX_MESSAGES) break;
    candidateTurns.unshift(turn); count += turn.length;
  }
  let omitted = turns.length - candidateTurns.length + (tailStart > start ? 1 : 0), truncated = summary?.truncated === true || (!fresh && seed?.truncated === true);
  const omission = encode('context_notice', '部分对话超出上下文预算，原文仍可在应用历史中查看。');
  remaining -= bytes(omission) + 1; // reserve a whole omission notice, never slice it
  const attachmentRefs = new Map((!fresh ? seed?.attachments || [] : []).map(old => { const ref = references[old.token] || references[old.path] || old; return [ref.path || ref.name, ref]; }));
  for (const turn of [...candidateTurns].reverse()) {
    let rows; const turnRefs = new Map();
    for (const namesOnly of [false,true]) {
      rows = turn.map(message => {
        const formatted = formatter.format(message.text, {namesOnly});
        for (const ref of formatted.references) turnRefs.set(ref.path || ref.name, ref);
        // Live history uses historyProvider, while persisted JSONL seeds use provider.
        return encode(message.role, formatted.text, message.historyProvider ?? message.provider);
      });
      if (rows.reduce((n,row)=>n+bytes(row)+1,0) <= remaining) break;
    }
    let size = rows.reduce((n,row)=>n+bytes(row)+1,0);
    if (handoff && size > remaining && !selected.length) {
      const excerptRows = rows.map(row => {
        const { role, text, provider } = JSON.parse(row);
        return encode(role, handoffExcerpt(text, role === 'user' ? 1400 : 700), provider);
      });
      const excerptSize = excerptRows.reduce((sum, row) => sum + bytes(row) + 1, 0);
      if (excerptSize < size && excerptSize <= remaining) {
        rows = excerptRows;
        size = excerptSize;
        omitted++;
        for (const [key, ref] of turnRefs) attachmentRefs.set(key, ref);
      }
    }
    if (size > remaining) { omitted++; for (const [key,ref] of turnRefs) attachmentRefs.set(key,ref); continue; }
    selected.unshift(...rows); remaining -= size;
  }
  // A first handoff spends only the space left after recent turns on older context.
  if (handoff && checkpoint?.summary && remaining > 1) {
    const extra = budgetSummary(checkpoint.summary, remaining - 1, formatter);
    if (extra.hasContent && bytes(extra.row) + 1 <= remaining) {
      summary = extra;
      remaining -= bytes(extra.row) + 1;
      truncated ||= extra.truncated;
    }
  }
  truncated ||= omitted > 0;
  const attachments = [];
  // Even an omitted oversized turn may contain useful file references. Add only
  // complete references; if a path cannot fit, fall back to the complete name.
  for (const ref of attachmentRefs.values()) {
    const token = ref.token || ref.path;
    let row = encode('attachment', token ? formatter.format(token).text : ref.name);
    if (bytes(row)+1 > remaining) row = encode('attachment', ref.name);
    if (bytes(row)+1 <= remaining) { attachments.push(row); remaining -= bytes(row)+1; }
  }
  const context = [notice, channels, summary?.row, ...(omitted ? [omission] : []), ...selected, ...attachments].filter(Boolean).join('\n');
  const kept = selected.map(row=>JSON.parse(row));
  // The seed cursor includes recent messages, so it cannot double as the summary boundary.
  const summaryEventIndex = fresh?.eventIndex ?? seed?.summaryEventIndex;
  return { context, seed: { summary: checkpoint?.summary || '', summaryEventIndex, messages: kept, attachments: [...attachmentRefs.values()], eventIndex: all.length, opaqueCompact, truncated }, info: { version: TRANSFER_PROTOCOL_VERSION, bytes: bytes(context), maxBytes, hasSummary: summary?.hasContent === true, opaqueCompact, truncated, omittedTurns: omitted, recentMessages: kept.length, historyEvents: all.length } };
}

export function preparePendingTransfer(entry, references = entry.transferReferences) {
  if (!entry.continuation || entry.continuationVersion >= TRANSFER_PROTOCOL_VERSION) return;
  const seed = entry.transferSeed;
  const plan = buildTransferContext({ ...entry, ...(seed ? {transferSeed:seed} : {}), ...(references ? {transferReferences:references} : {}) });
  Object.assign(entry, {continuation:plan.context,continuationVersion:TRANSFER_PROTOCOL_VERSION,transferContextInfo:plan.info,transferSeed:plan.seed});
}
