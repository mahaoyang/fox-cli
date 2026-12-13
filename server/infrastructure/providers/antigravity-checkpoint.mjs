import { open, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// ACP v1 reports end_turn even without a checkpoint. Only inspect bytes
// appended by this command, never a previous summary in the same session.
export async function checkpointReader(home, sessionId) {
  if (!home || !/^[a-zA-Z0-9_-]+$/.test(sessionId)) return null;
  const file = join(home, '.gemini', 'antigravity-cli', 'brain', sessionId, '.system_generated', 'logs', 'transcript_full.jsonl');
  let original;
  try { original = await stat(file); }
  catch (error) {
    if (error.code !== 'ENOENT') return null;
  }
  const offset = original?.size ?? 0;
  return async () => {
    const deadline = performance.now() + 5000;
    let previousSize = offset;
    for (;;) {
      try {
        const current = await stat(file);
        original ??= current;
        if (current.ino !== original.ino || current.dev !== original.dev) return false;
        const { size } = current;
        if (size < previousSize || size - offset > 2 ** 20) return false;
        if (size > previousSize) {
          const handle = await open(file, 'r');
          const buffer = Buffer.alloc(size - offset);
          try {
            // Rotation between stat and open must not confirm a different transcript.
            const opened = await handle.stat();
            if (opened.ino !== original.ino || opened.dev !== original.dev) return false;
            for (let read = 0; read < buffer.length;) {
              const { bytesRead } = await handle.read(buffer, read, buffer.length - read, offset + read);
              if (!bytesRead) return false;
              read += bytesRead;
            }
          } finally { await handle.close(); }
          previousSize = size;
          let command = false, done = false;
          for (const line of buffer.toString().split('\n')) {
            if (!line.trim()) continue;
            let row;
            try { row = JSON.parse(line); } catch { break; } // partial last line
            if (row.type === 'USER_INPUT') {
              if (command || !/^<USER_REQUEST>\s*\/compact\s*<\/USER_REQUEST>/.test(row.content)) return false;
              command = true;
            }
            if (command && row.type === 'CHECKPOINT' && row.source === 'SYSTEM' && row.status === 'DONE') done = true;
          }
          if (done) return true;
        }
      } catch (error) { if (error.code !== 'ENOENT') return false; }
      const remaining = deadline - performance.now();
      if (remaining <= 0) return false;
      await sleep(Math.min(200, remaining));
    }
  };
}
