import { compactJob } from '../tasks/compaction-jobs.mjs';

// Tasks shown as a breathing session dot. Only prompts can leave an unread reply.
export const showsSessionActivity = task => task.kind === 'prompt' || task.kind === 'compact';
export function sessionReplyStatus({ profileId, sessionId, taskId, kind, status }) {
  return { profileId, sessionId, taskId, kind, status };
}

export function createBackendQueries({ thresholdRevision = () => 0, cliThreshold = () => 80, instances, conversations, sanitize, formDefaults, DATA, defaultImportPath, machineId, sessions, activeSessionIds, acpProcesses, runner, queueService }) {
  return {
    state: () => ({ instances: [...instances.values()].filter(item => !item.archived).map(sanitize), formDefaults, dataDir: DATA, defaultImportPath, machineId }),
    profile: id => instances.get(id),
    sessionTitles() {
      const titles = [];
      for (const [profileId, entries] of conversations) {
        const profile = instances.get(profileId);
        if (!profile || profile.archived) continue;
        for (const { sessionId, title, archivedAt } of entries.values()) {
          if (!archivedAt) titles.push({ profileId, sessionId, title });
        }
      }
      return titles;
    },
    sessionReplies() {
      const latest = new Map();
      for (const task of runner.recent('prompt')) {
        if (task.status !== 'succeeded') continue;
        if (!conversations.get(task.profileId)?.has(task.sessionId)) continue;
        latest.set(`${task.profileId}:${task.sessionId}`, sessionReplyStatus(task));
      }
      // Replay unread candidates before restoring active indicators. A newer
      // cancellation or running turn must not hide an unseen successful reply.
      const running = runner.list().filter(task => showsSessionActivity(task) && conversations.get(task.profileId)?.has(task.sessionId));
      return [...latest.values(), ...running.map(sessionReplyStatus)];
    },
    ready(id) {
      const item = instances.get(id);
      if (!item) return null;
      return { cliThreshold: cliThreshold(item.provider), thresholdRevision: thresholdRevision(item.provider), settings: item.settings, settingsSource: item.settingsSource, status: acpProcesses.has(id) ? 'running' : 'stopped', sessionId: sessions.get(id), activeSessionIds: activeSessionIds(id), tasks: runner.list(id), queues: queueService.list(id), newWorkRevision: item.workState?.revision || 0 };
    },
    compact(id, sessionId, jobId) { return jobId ? compactJob(runner.get(id, sessionId, jobId)) : null; },
  };
}
