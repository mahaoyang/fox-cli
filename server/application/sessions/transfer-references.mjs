import path from 'node:path';
import { contentText } from '../../../shared/policies/content.js';
import { updateMetadata } from '../../../shared/policies/providers.js';

export const MAX_TRANSFER_PATH_BYTES = 1024;
const nameOf = (name, token = '') => String(name || token.replace(/^⟦(?:路径:|目录:)?|⟧$/g, '') || '历史附件').replace(/[\x00-\x1f\x7f]/g, ' ').trim();
const escaped = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Resolve metadata/existence only; history must never read or embed file bytes.
export function createTransferReferenceResolver(pathExists) {
  return async function transferReferences(entry, files = entry.files || {}, cwd = entry.cwd) {
    const refs = {}, checks = new Map();
    const exists = file => {
      if (!checks.has(file)) checks.set(file, pathExists(file));
      return checks.get(file);
    };
    const relocate = file => {
      if (!file || !entry.cwd || !cwd) return file;
      const relative = path.relative(entry.cwd, file);
      return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) ? path.join(cwd, relative) : file;
    };
    for (const [token, old] of Object.entries(entry.files || {})) {
      const file = files[token];
      const ref = { token, name: nameOf(file?.name || old.name, token), ...(file?.path && await exists(file.path) ? { path: file.path } : {}) };
      refs[token] = ref;
      if (old.path) { refs[old.path] = ref; refs[JSON.stringify(old.path)] = ref; }
      if (file?.path) { refs[file.path] = ref; refs[JSON.stringify(file.path)] = ref; }
    }
    // Keep aliases needed by full summaries on subsequent hops; their paths always
    // point to this hop's files rather than a retired workspace.
    for (const [alias, old] of Object.entries(entry.transferReferences || {})) {
      if (old.token && refs[old.token]) refs[alias] = refs[old.token];
    }
    const texts = [entry.transferSeed?.summary, entry.continuation, ...(entry.transferSeed?.messages || []).map(row => row.text)];
    for (const packet of entry.events || []) {
      const update = packet.update || packet;
      if (['user_message_chunk', 'agent_message_chunk'].includes(update.sessionUpdate)) texts.push(contentText(update.content));
      const summary = updateMetadata(update).conversationSummary;
      if (typeof summary === 'string') texts.push(summary);
    }
    for (const text of texts) for (const match of String(text || '').matchAll(/⟦(?:路径:|目录:)([^⟧\n]+)⟧/g)) {
      if (refs[match[0]]) continue;
      let file;
      try { file = relocate(decodeURIComponent(match[1])); } catch { /* Invalid references retain only their label. */ }
      const ref = { token: match[0], name: nameOf(file ? file.split(/[\\/]/).at(-1) : '历史附件'), ...(file && await exists(file) ? { path: file } : {}) };
      refs[match[0]] = ref;
      if (file) { refs[file] = ref; refs[JSON.stringify(file)] = ref; }
    }
    return refs;
  };
}

export function referenceFormatter(references = {}) {
  const keys = Object.keys(references).filter(key => key && !/^(?:[\\/]|[a-zA-Z]:[\\/])$/.test(key)).sort((a,b) => b.length-a.length);
  const patterns = keys.map(key => escaped(key) + (/^(?:\/|[a-zA-Z]:|\\\\)/.test(key) ? String.raw`(?![\p{L}\p{N}._/\\-])` : ''));
  const matcher = new RegExp([...patterns, '⟦[^⟧\\n]+⟧'].join('|'), 'gu');
  function format(text, { namesOnly = false } = {}) {
    const used = [];
    // Canonical historical embedded resources may appear in native rollout text.
    // Strip their body before any budgeting, retaining only known path/name.
    text = String(text || '');
    const headers = [...text.matchAll(/<file\s+name=("(?:\\.|[^"\\])*")\s+path=("(?:\\.|[^"\\])*")\s+uri="(?:\\.|[^"\\])*">/g)];
    if (headers.length) {
      // Resource text is not escaped XML: file contents may themselves contain
      // </file>. Remove through the last closing tag, never leak a body suffix.
      const first = headers[0].index, last = text.lastIndexOf('</file>');
      const end = last >= first ? last + '</file>'.length : text.length;
      const labels = headers.filter(header=>header.index<end).map(header=>{
        try { const file=JSON.parse(header[2]); return references[file] ? file : nameOf(JSON.parse(header[1])); } catch { return '历史附件'; }
      });
      text = text.slice(0,first) + labels.join(' ') + text.slice(end);
    }
    const value = text.replace(matcher, token => {
      const ref = references[token] || { name: nameOf(undefined, token) };
      used.push(ref);
      return !namesOnly && ref.path && Buffer.byteLength(ref.path) <= MAX_TRANSFER_PATH_BYTES ? JSON.stringify(ref.path) : ref.name;
    });
    return { text: value, references: used };
  }
  return { format };
}
