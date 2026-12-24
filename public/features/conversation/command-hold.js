const HOLD_MS = 800;

// Codex reports the shell wrapper too: /bin/bash -lc 'echo 1' reads better as echo 1.
function unwrapShell(text) {
  const script = text.match(/^(?:\/\S+\/)?(?:ba|z)?sh -l?c\s+(\S[^]*)$/)?.[1];
  return script?.match(/^'([^']+)'$|^"([^"\\]+)"$/)?.slice(1).find(Boolean) ?? script ?? text;
}

// Some agents title the card with the tool name only ("Bash"); the command itself is in the input.
export function commandText({ title, input }) {
  if (typeof input === 'string' && input.length < 20_000 && input.trimStart().startsWith('{')) {
    try {
      const { command } = JSON.parse(input);
      const text = Array.isArray(command) ? command.join(' ') : command;
      if (typeof text === 'string' && text.trim()) return unwrapShell(text);
    } catch { /* Input is still incomplete; use the title. */ }
  }
  return unwrapShell(String(title || '工具调用'));
}

// Display-only: keep each command in the live row long enough to read, however fast it finishes.
// Commands that arrive during a hold are not queued; the row moves on to the newest state.
export function createCommandHold(onExpire, now = () => performance.now()) {
  let tool = null, title, owner, until = 0, timer = null;
  function reset() {
    clearTimeout(timer);
    tool = title = owner = null; timer = null; until = 0;
  }
  return {
    reset,
    // Returns the tool message the live row should show, or null to show the latest message itself.
    pick(last, key) {
      if (tool && owner !== key) reset();
      if (last?.role === 'user') { reset(); return null; }
      if (tool && last !== tool) {
        const remaining = until - now();
        if (remaining > 0) {
          timer ??= setTimeout(() => { timer = null; onExpire(); }, Math.ceil(remaining));
          return tool;
        }
      }
      if (last?.role !== 'tool') { reset(); return null; }
      if (last !== tool || last.title !== title) {
        clearTimeout(timer);
        tool = last; title = last.title; owner = key; until = now() + HOLD_MS;
        timer = null;
      }
      return tool;
    },
  };
}
