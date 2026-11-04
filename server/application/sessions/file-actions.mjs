import { openInFileManager } from '../../infrastructure/files/file-manager.mjs';
import { addFile, searchFiles, previewFile } from '../../infrastructure/files/attachments.mjs';
import { actionResult } from '../result.mjs';
import path from 'node:path';

export function createSessionFileActions({ DATA, lifecycle, conversations, saveConversations }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
      if (['search-files', 'preview-file', 'add-file'].includes(command)) {
        const entry = conversations.get(id)?.get(query.get('sessionId'));
        if (!entry || entry.archivedAt) return actionResult(409,{error:'请先选择可用会话'});
        if (command === 'preview-file') return actionResult(200,await previewFile(entry, query.get('preview')));
        if (command === 'search-files') return actionResult(200,await searchFiles(entry.cwd, (query.get('q') || '').slice(0,200)));
        const data = input;
        return await lifecycle.writeSession(id, entry.sessionId, async () => {
          if (conversations.get(id)?.get(entry.sessionId) !== entry || entry.archivedAt) {
            return actionResult( 409, { error: '会话已更改，请重试' });
          }
          const result = await addFile(entry, DATA, data, item.provider);
          await saveConversations();
          return actionResult( 201, result);
        });
      }

      if (command === 'open-directory') {
        const data = input;
        const entry = conversations.get(id)?.get(data.sessionId);
        if (data.target === 'path') {
          if (!entry) return actionResult( 400, { error: '会话不存在' });
          await openInFileManager(data.path, { cwd: entry.cwd });
        } else {
          const directory = data.target === 'workspace' ? item.cwd : data.target === 'session' ? entry?.cwd : null;
          if (!directory) return actionResult( 400, { error: '目录不存在或未选择会话' });
          await openInFileManager(directory, { cwd: item.cwd });
        }
        return actionResult( 200, { ok: true });
      }

  };
}
