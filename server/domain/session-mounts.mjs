// Session-level context mounts (tools + channel/playlist) normalization and lifecycle helpers.

export function normalizeChannelMount(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const channelId = typeof raw.channelId === 'string' ? raw.channelId.trim().slice(0, 256) : '';
  if (!channelId) return null;
  const channelName = typeof raw.channelName === 'string' ? raw.channelName.trim().slice(0, 256) : '';
  const playlistId = typeof raw.playlistId === 'string' ? raw.playlistId.trim().slice(0, 256) : '';
  const playlistTitle = typeof raw.playlistTitle === 'string' ? raw.playlistTitle.trim().slice(0, 256) : '';
  return {
    channelId,
    channelName: channelName || channelId,
    playlistId,
    playlistTitle,
  };
}

export function normalizeMountsPatch(raw, existing = null) {
  const prev = existing && typeof existing === 'object' ? existing : {};
  const next = {
    selectedTools: Array.isArray(prev.selectedTools) ? [...prev.selectedTools] : [],
    channel: normalizeChannelMount(prev.channel),
    injectedTools: Array.isArray(prev.injectedTools) ? [...prev.injectedTools] : [],
    injectedChannelSig: typeof prev.injectedChannelSig === 'string' ? prev.injectedChannelSig : '',
  };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    if (Array.isArray(raw.selectedTools)) {
      const seen = new Set();
      next.selectedTools = [];
      for (const id of raw.selectedTools) {
        if (typeof id !== 'string') continue;
        const clean = id.trim().slice(0, 256);
        if (clean && !seen.has(clean)) {
          seen.add(clean);
          next.selectedTools.push(clean);
        }
        if (next.selectedTools.length >= 100) break;
      }
    }
    if ('channel' in raw) {
      next.channel = normalizeChannelMount(raw.channel);
    }
  }
  return next;
}

export function resetInjectedMounts(mounts) {
  if (!mounts || typeof mounts !== 'object') return null;
  const selectedTools = Array.isArray(mounts.selectedTools) ? [...mounts.selectedTools] : [];
  const channel = normalizeChannelMount(mounts.channel);
  if (!selectedTools.length && !channel) return null;
  return {
    selectedTools,
    channel,
    injectedTools: [],
    injectedChannelSig: '',
  };
}

// Reset injected state on an entry after compaction; bumps the epoch so in-flight prompt commits are discarded.
export function resetEntryMounts(entry) {
  if (!entry?.workState?.mounts) return;
  const reset = resetInjectedMounts(entry.workState.mounts);
  if (reset) entry.workState.mounts = reset;
  else delete entry.workState.mounts;
  entry._mountsResetEpoch = (entry._mountsResetEpoch || 0) + 1;
}

export function channelMountSig(channel) {
  if (!channel?.channelId) return '';
  return `${channel.channelId}|${channel.playlistId || ''}`;
}
