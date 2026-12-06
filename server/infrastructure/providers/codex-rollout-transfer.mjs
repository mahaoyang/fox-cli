import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';

export async function readCompactedRollout(home, sid) {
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
  if (!file) return null;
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
  return compacted ? { summary, events } : null;
}
