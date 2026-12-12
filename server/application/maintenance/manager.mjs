import { createPeriodicTask } from '../../foundation/periodic-task.mjs';

export function createMaintenance({ DATA, conversations, saveConversations, lifecycle, runtimes, appSettings, collectAttachments }) {
async function cleanupAttachments() {
  const result = { cleaned: 0, bytes: 0, errors: [] };
  try {
    const next = collectAttachments(DATA, [...conversations.values()].flatMap(rows => [...rows.values()]), Date.now(), appSettings?.cleanup?.attachmentHours ?? 72);
    result.cleaned += next.cleaned; result.bytes += next.bytes; result.errors.push(...next.errors);
  } catch (error) { result.errors.push(error.message); }
  if (result.cleaned) await saveConversations();
  return result;
}
const history = createPeriodicTask({ intervalMs: 60 * 60 * 1000, initialMs: 10000, async run() {
  await Promise.all([
    lifecycle.cleanup().catch(error => console.error('历史清理失败：', error.message)),
  ]);
} });
let initialRuntimeMaintenance = true;
const versions = createPeriodicTask({ intervalMs: 30000, run() {
  if (initialRuntimeMaintenance) {
    try { runtimes.cleanupLegacyManaged?.(); } catch (error) { console.error('旧托管版本清理失败：' + error.message); }
  }
  for (const { name, versions, busy } of runtimes.status()) {
    if (busy || runtimes.repairs.has(name) || (!initialRuntimeMaintenance && versions.length <= 1)) continue;
    try { runtimes.prune(name); } catch (error) { console.error('版本清理失败：' + error.message); }
  }
  initialRuntimeMaintenance = false;
} });
  return { cleanupAttachments, async dispose() { await Promise.all([history.dispose(), versions.dispose()]); } };
}
