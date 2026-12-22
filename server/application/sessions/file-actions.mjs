import { actionResult } from '../result.mjs';
import { readMounts } from '../../domain/session-mounts.mjs';

export function createSessionFileActions({ listTools, openInFileManager, addFile, searchFiles, previewFile, DATA, lifecycle, conversations, saveConversations }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, item }) => {
      if (['search-files', 'preview-file', 'add-file'].includes(command)) {
        const entry = conversations.get(id)?.get(query.get('sessionId'));
        if (!entry || entry.archivedAt) return actionResult(409,{error:'请先选择可用会话'});
        if (command === 'preview-file') return actionResult(200,await previewFile(entry, query.get('preview')));
        if (command === 'search-files') return actionResult(200,await searchFiles(entry.cwd, (query.get('q') || '').slice(0,200)));
        const data = input;
        return await lifecycle.writeSession(id, entry.sessionId, async () => {
          if (conversations.get(id)?.get(entry.sessionId) !== entry || entry.archivedAt) {
            return actionResult(409, { error: '会话已更改，请重试' });
          }
          const result = await addFile(entry, DATA, data, item.provider);
          await saveConversations();
          return actionResult(201, result);
        });
      }

      if (command === 'open-directory') {
        const data = input;
        const entry = conversations.get(id)?.get(data.sessionId);
        if (data.target === 'path') {
          if (!entry) return actionResult(400, { error: '会话不存在' });
          const { selectedTools, contexts } = readMounts(entry.workState?.mounts);
          try {
            await openInFileManager(data.path, {
              cwd: entry.cwd, hints: data.hints, sessionHints: data.sessionHints, openFile: data.open === 'file',
              episode: { selectedTools, listTools, channelId: contexts['channel-bridge']?.channelId },
            });
          } catch (error) {
            if (!error.candidates) throw error;
            return actionResult(200, { ok: false, candidates: error.candidates });
          }
        } else {
          const directory = data.target === 'workspace' ? item.cwd : data.target === 'session' ? entry?.cwd : null;
          if (!directory) return actionResult(400, { error: '目录不存在或未选择会话' });
          await openInFileManager(directory, { cwd: item.cwd });
        }
        return actionResult(200, { ok: true });
      }

  };
}
