// App-owned history marker; independent of provider-specific compaction notices.
export function compactionText({ status, error }) {
  if (status === 'completed') return '上下文已压缩';
  if (status === 'cancelled') return '压缩已取消';
  if (status === 'failed') return `压缩失败${error ? `：${typeof error === 'string' ? error : JSON.stringify(error)}` : ''}`;
  return typeof error === 'string' && error ? `压缩结果未确认 · ${error}` : '压缩结果未确认';
}
