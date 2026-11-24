import { Buffer } from 'node:buffer';

const maxLineBytes = 64 * 1024 * 1024;

// Buffer bytes up to one RPC message so split UTF-8 sequences decode together.
export function readLines(stream, onLine, onError, limit = maxLineBytes) {
  let chunks = [], size = 0, failed = false;
  const emit = () => {
    const line = Buffer.concat(chunks, size).toString('utf8');
    chunks = [];
    size = 0;
    onLine(line);
  };
  const fail = error => {
    if (failed) return;
    failed = true;
    chunks = [];
    size = 0;
    onError(error);
  };
  stream.on('error', fail);
  stream.on('data', chunk => {
    if (failed) return;
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      size += end - start;
      if (size > limit) {
        fail(new Error(`CLI 输出的单条消息超过 ${limit} 字节，连接已关闭`));
        return;
      }
      if (end > start) chunks.push(chunk.subarray(start, end));
      if (newline < 0) break;
      emit();
      start = newline + 1;
    }
  });
  stream.on('end', () => { if (!failed && size) emit(); });
}
