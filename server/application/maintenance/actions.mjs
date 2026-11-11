import { listAttachments, deleteAttachments } from '../../infrastructure/files/attachment-library.mjs';
import { previewFile } from '../../infrastructure/files/attachments.mjs';
import { openInFileManager } from '../../infrastructure/files/file-manager.mjs';
import { actionResult } from '../result.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { validateRetention } from '../../domain/retention.mjs';

export function createMaintenanceActions({ profileState, DATA, instances, loginProcesses, proxyProcesses, acpProcesses, importingProfiles, instanceHome, save, lifecycle, cleanupAttachments, conversations }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
    const entries = () => [...(conversations?.values() || [])].flatMap(rows => [...rows.values()]);
    if (command === 'list-attachments') return actionResult(200, { files: listAttachments(DATA, entries()) });
    if (command === 'delete-attachments') return actionResult(200, deleteAttachments(DATA, input.paths, entries(), input.confirmed));
    if (command === 'preview-attachment' || command === 'open-attachment') {
      const row = listAttachments(DATA, entries()).find(row => row.path === (query.get('path') || input.path));
      if (!row) return actionResult(404, { error: '附件不存在' });
      if (command === 'preview-attachment') return actionResult(200, await previewFile({}, row.token));
      await openInFileManager(path.dirname(row.path), { cwd: DATA });
      return actionResult(200, { ok: true });
    }
    if (command === 'preview-cleanup') return actionResult( 200, lifecycle.expirationPreview(query.has('days') ? validateRetention({ enabled: true, days: Number(query.get('days')) }) : undefined));
    if (command === 'cleanup-history') {
      const result = await lifecycle.cleanup();
      const native = await lifecycle.cleanupDeletedWorkspaces();
      return actionResult( 200, { ...result, nativeCleaned: native.cleaned, nativeSkipped: native.skipped, nativeErrors: native.errors });
    }
    if (command === 'preview-clear') return actionResult( 200, lifecycle.archivedPreview());
    if (command === 'clear-history') return actionResult( 200, await lifecycle.clearArchived());
    if (command === 'preview-clear-unkept') return actionResult(200, lifecycle.unkeptArchivedPreview());
    if (command === 'clear-history-unkept') return actionResult(200, await lifecycle.clearUnkeptArchived());
    if (command === 'cleanup-projects') return actionResult( 200, lifecycle.cleanupOrphanProjects());
    if (command === 'cleanup-attachments') return actionResult( 200, await cleanupAttachments());
    if (command === 'cleanup-profiles') {
      const root = path.join(DATA, 'profiles');
      // Only manager-owned direct children; never follow a replaced profiles root.
      if (fs.existsSync(root) && (fs.lstatSync(root).isSymbolicLink() || fs.realpathSync(root) !== path.resolve(root))) throw new Error('配置目录路径已改变，未清理');
      let cleaned = 0; const errors = [];
      for (const entry of fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }) : []) {
        const id = entry.name, item = instances.get(id);
        if ((item && !item.archived) || importingProfiles.has(id) || acpProcesses.has(id) || loginProcesses.has(id) || proxyProcesses.has(id)) continue;
        // Synchronous removal keeps profile creation and cleanup from interleaving.
        try {
          fs.rmSync(path.join(root, id), { recursive: true, force: true });
          if (item?.archived) profileState.remove(id);
          cleaned++;
        } catch (error) { errors.push(`${id}：${error.message}`); }
      }
      for (const [id, item] of instances) if (item.archived && !fs.existsSync(instanceHome(id)) && !acpProcesses.has(id) && !loginProcesses.has(id) && !proxyProcesses.has(id)) profileState.remove(id);
      save();
      const deleted = await lifecycle.cleanupDeletedWorkspaces();
      return actionResult( 200, { cleaned: cleaned + deleted.cleaned, skipped: deleted.skipped, errors: [...errors, ...deleted.errors] });
    }
  };
}
