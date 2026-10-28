// Background diagnostics stay available without interrupting a conversation.
export function logNotification(text) {
  const lines = text.split('\n').filter(line =>
    !/ExperimentalWarning: SQLite is an experimental feature|Use .?node --trace-warnings/i.test(line) &&
    !(/\b(?:bwrap|bubblewrap)\b/i.test(line) && /sandbox|prerequisite|package manager|bundled|not found/i.test(line)) &&
    !/failed to refresh available models|模型列表(?:加载|查询)失败|模型配置读取失败/i.test(line));
  return lines.filter(line => /error|failed|not found/i.test(line)).join('\n').trim();
}
