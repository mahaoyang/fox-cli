// App-owned history marker; independent of provider-specific compaction notices.
export function compactionText({ status, error }) {
  if (status === 'completed') return '上下文已压缩';
  if (status === 'cancelled') return '压缩已取消';
  const label = status === 'failed' ? '压缩失败' : '压缩结果未确认';
  return error ? `${label}：${typeof error === 'string' ? error : JSON.stringify(error)}` : label;
}
