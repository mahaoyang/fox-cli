import { conversationMetadata } from '../../domain/conversation-record.mjs';
import { providerFor } from '../../../shared/policies/providers.js';

export function createProfileQueries({ thresholdRevision = () => 0, cliThreshold = () => 80, runtimes, instanceHome, loginProcesses, acpProcesses, sessions, activeSessionIds, runner, queues, conversations, managedWorkspace }) {
function sanitize(item) {
  return { ...item, cliThreshold: cliThreshold(item.provider), thresholdRevision: thresholdRevision(item.provider), provider: providerFor(item).id, resolvedCliPath: item.provider === 'codex' ? (item.codexPath !== 'codex' ? item.codexPath : runtimes.records.codex?.current ? runtimes.binary('codex') : null) : null, platform: process.platform, resolvedKiroPath: item.kiroPath && item.kiroPath !== 'kiro-cli' ? item.kiroPath : (runtimes.records['kiro-cli']?.current ? runtimes.binary('kiro-cli') : null), home: instanceHome(item.id), proxyUri: '', proxyConfigured: Boolean(item.proxyUri), proxyType: item.proxyUri?.includes('"hysteria2"') || item.proxyUri?.startsWith('hy2:') || item.proxyUri?.startsWith('hysteria2:') ? 'Hysteria2' : item.proxyUri ? 'Shadowsocks' : '',
    loginPending: loginProcesses.has(item.id), status: acpProcesses.has(item.id) ? 'running' : loginProcesses.has(item.id) ? 'login' : 'stopped',
    sessionId: sessions.get(item.id) || null, activeSessionIds: activeSessionIds(item.id), tasks: runner.list(item.id), queues: queues()?.list(item.id) || [], conversations: [...(conversations.get(item.id)?.values() || [])].filter(entry => !entry.archivedAt).map(entry => ({ ...conversationMetadata(entry, ['continuation', 'expertTask', 'expertQueue', 'description', 'legacyExpertRoles']), historyVersion: entry.historyVersion, canCleanWorkspace: managedWorkspace(entry.cwd) })) };
}
  return { profile: sanitize };
}
