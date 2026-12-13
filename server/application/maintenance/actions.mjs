import { actionResult } from '../result.mjs';
import path from 'node:path';
import { validateRetention } from '../../domain/retention.mjs';

export function createMaintenanceActions({ durableTasks, durableLaunch, profileFiles, profileState, DATA, instances, loginProcesses, proxyProcesses, acpProcesses, importingProfiles, save, lifecycle, cleanupAttachments, conversations, appendReferences, readAttachmentReferences, listAttachments, deleteAttachments, previewFile, openInFileManager }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
    const entries = () => [...(conversations?.values() || [])].flatMap(rows => [...rows.values()]);
    if (command === 'prepare-background-shutdown') {
      if (!durableLaunch) return actionResult(200, { remaining: 0 });
      const result = await durableLaunch.prepareShutdown();
      return actionResult(result.remaining ? 409 : 200, result);
    }
    if (command === 'list-attachments') {
      const full = query.get('references') !== '0';
      const files = listAttachments(DATA, entries(), { references: full && !readAttachmentReferences });
      if (full && files.length && readAttachmentReferences) {
        const paths = files.map(({ path, name }) => ({ path, name }));
        for (const file of files) file.references = [];
        // Yield between sessions so interactive page reads can interleave.
        for (const [profile, rows] of conversations) for (const entry of rows.values()) {
          appendReferences(files, entry, await readAttachmentReferences(profile, entry, paths));
        }
      }
      return actionResult(200, { files });
    }
    if (command === 'delete-attachments') return actionResult(200, deleteAttachments(DATA, input.paths, entries(), input.confirmed));
    if (command === 'preview-attachment' || command === 'open-attachment') {
      const row = listAttachments(DATA, entries(), { references: false }).find(row => row.path === (query.get('path') || input.path));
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
      let cleaned = 0; const errors = [];
      for (const id of profileFiles.listProfileHomes()) {
        const item = instances.get(id);
        if (durableTasks?.blocks({ profileId: id }) || (item && !item.archived) || importingProfiles.has(id) || acpProcesses.has(id) || loginProcesses.has(id) || proxyProcesses.has(id)) continue;
        // Synchronous removal keeps profile creation and cleanup from interleaving.
        try {
          profileFiles.discardProfile(id);
          if (item?.archived) profileState.remove(id);
          cleaned++;
        } catch (error) { errors.push(`${id}：${error.message}`); }
      }
      for (const [id, item] of instances) if (item.archived && !durableTasks?.blocks({ profileId: id }) && !profileFiles.profileHomeExists(id) && !acpProcesses.has(id) && !loginProcesses.has(id) && !proxyProcesses.has(id)) profileState.remove(id);
      save();
      const deleted = await lifecycle.cleanupDeletedWorkspaces();
      return actionResult( 200, { cleaned: cleaned + deleted.cleaned, skipped: deleted.skipped, errors: [...errors, ...deleted.errors] });
    }
  };
}
