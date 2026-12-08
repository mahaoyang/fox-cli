export const MAX_CHANNEL_PLAYLISTS = 20;

const text = value => typeof value === 'string' ? value.trim().slice(0, 256) : '';

export function channelPlaylistId(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  return /^[A-Za-z0-9_-]{1,256}$/.test(id) ? id : '';
}

export function normalizeChannelMount(value) {
  const channelId = text(value?.channelId);
  if (!channelId) return null;
  // Legacy sessions stored a single playlist. An explicit empty array clears it.
  const candidates = Array.isArray(value.playlists)
    ? value.playlists
    : [{ id: value.playlistId, title: value.playlistTitle }];
  const playlists = new Map();
  for (const item of candidates) {
    const id = channelPlaylistId(item?.id);
    if (!id || playlists.has(id)) continue;
    playlists.set(id, { id, title: text(item.title) || id });
    if (playlists.size === MAX_CHANNEL_PLAYLISTS) break;
  }
  return { channelId, channelName: text(value.channelName) || channelId, playlists: [...playlists.values()] };
}
