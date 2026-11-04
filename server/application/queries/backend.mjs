export function createBackendQueries({ instances, sanitize, formDefaults, DATA, defaultImportPath, machineId, sessions, activeSessionIds, acpProcesses, runner, queueService, compaction }) {
  return {
    state: () => ({ instances: [...instances.values()].filter(item => !item.archived).map(sanitize), formDefaults, dataDir: DATA, defaultImportPath, machineId }),
    profile: id => instances.get(id),
    ready(id) {
      const item = instances.get(id);
      if (!item) return null;
      return { settings: item.settings, settingsSource: item.settingsSource, status: acpProcesses.has(id) ? 'running' : 'stopped', sessionId: sessions.get(id), activeSessionIds: activeSessionIds(id), tasks: runner.list(id), queues: queueService.list(id) };
    },
    compact(id, sessionId, jobId) { const job = compaction.get(id, sessionId); return job?.jobId === jobId ? job : null; },
  };
}
