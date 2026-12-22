import { esc } from '../../ui/dom.js';

// Presentation shared by asset cleanup and permanent channel removal.
export function cleanupFiles(files) {
  return files.length ? `<ul>${files.map(file => `<li>${esc(file.path)}</li>`).join('')}</ul>` : '';
}

export function cleanupSummary(result) {
  const warnings = (result.warnings?.length || 0) + (result.token_warnings?.length || 0);
  return `已清理 ${result.removed?.length || 0} 份托管副本。${warnings ? `有 ${warnings} 项文件未能清理。` : ''}`;
}

export async function runCleanupAction(button, toast, operation) {
  button.disabled = true;
  try { await operation(); }
  catch (error) { toast(error); }
  finally { button.disabled = false; }
}
