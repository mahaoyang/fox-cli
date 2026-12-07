import { api } from '../modules/api.js';
import { mountChannelControls } from './channel-view.js';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// The production tools a channel session needs. Picking a channel switches them on and
// clearing it switches them off; their own switches stay free in between.
const CHANNEL_TOOLS = ['builtin:compshare-cli', 'builtin:xiangongyun', 'builtin:media-postprocess', 'video-studio', 'assets-downloader', 'demo-recorder', 'local:github-radar'];

export function bindChannelMount({ $, toast, currentKey, persistCurrentMounts, linkTools, captureView, isBusy }) {
  mountChannelControls();
  const channelControls = $('.session-channel-controls');
  const channelBtn = $('#session-channel-btn');
  const playlistBtn = $('#session-playlist-btn');
  const channelMenu = $('#session-channel-menu');
  let activeMenuKind = ''; // '' | 'channel' | 'playlist'
  let channelsLoaded = false;
  let channelsUnavailable = false;
  let channelsCatalog = [];
  const playlistsCache = new Map(); // channelId -> playlists[]
  const channelCtxBySession = new Map();
  let catalogRevision = 0;
  let menuRevision = 0;

  async function loadChannelsCatalog(force = false) {
    if (!channelBtn || document.documentElement.dataset.videoTools !== 'on') return;
    if (channelsLoaded && !force) return;
    const revision = ++catalogRevision;
    try {
      const res = await api('/api/channels/status');
      if (revision !== catalogRevision) return;
      if (res?.installError) {
        channelsUnavailable = true;
        channelsCatalog = [];
        channelControls?.classList.add('hidden');
        return;
      }
      channelsUnavailable = false;
      channelsLoaded = true;
      channelsCatalog = Array.isArray(res?.channels)
        ? res.channels.filter(channel => channel.status !== 'archived' && channel.status !== 'disconnected')
        : [];
      for (const ch of channelsCatalog) {
        const cid = ch.id || ch.channel_id || '';
        if (cid && Array.isArray(ch.playlists) && ch.playlists.length > 0) {
          playlistsCache.set(cid, ch.playlists);
        }
      }
      channelControls?.classList.toggle('hidden', channelsCatalog.length === 0);
      renderChannelSelectors();
    } catch {
      if (revision !== catalogRevision) return;
      channelsUnavailable = true;
      channelsCatalog = [];
      channelControls?.classList.add('hidden');
    }
  }

  async function loadPlaylistsForChannel(channelId, force = false) {
    if (!channelId) return [];
    if (!force && playlistsCache.has(channelId)) return playlistsCache.get(channelId);
    try {
      const res = await api(`/api/channels/${encodeURIComponent(channelId)}/playlists`);
      const list = Array.isArray(res?.playlists) ? res.playlists : [];
      playlistsCache.set(channelId, list);
      return list;
    } catch {
      return [];
    }
  }

  function closeChannelMenu() {
    menuRevision++;
    activeMenuKind = '';
    if (channelMenu) {
      channelMenu.classList.add('hidden');
      channelMenu.innerHTML = '';
    }
  }

  function renderChannelSelectors() {
    if (!channelBtn || !playlistBtn) return;
    const key = currentKey();
    const ctx = (key && channelCtxBySession.get(key)) || { channelId: '', channelName: '', playlistId: '', playlistTitle: '' };

    const chLabelEl = channelBtn.querySelector('.session-channel-label');
    const chLabel = ctx.channelId ? (ctx.channelName || ctx.channelId) : '';
    if (chLabelEl) chLabelEl.textContent = chLabel;
    else channelBtn.textContent = chLabel || '频道';
    channelBtn.classList.toggle('is-active', Boolean(ctx.channelId));

    const plLabelEl = playlistBtn.querySelector('.session-playlist-label');
    if (!ctx.channelId) {
      if (plLabelEl) plLabelEl.textContent = '';
      else playlistBtn.textContent = '列表';
      playlistBtn.disabled = true;
      playlistBtn.classList.remove('is-active');
      return;
    }

    playlistBtn.disabled = false;
    const plLabel = ctx.playlistId ? (ctx.playlistTitle || ctx.playlistId) : '';
    if (plLabelEl) plLabelEl.textContent = plLabel;
    else playlistBtn.textContent = plLabel || '列表';
    playlistBtn.classList.toggle('is-active', Boolean(ctx.playlistId));
  }

  function openChannelMenu(kind) {
    if (!channelMenu) return;
    if (activeMenuKind === kind && !channelMenu.classList.contains('hidden')) {
      closeChannelMenu();
      return;
    }
    const key = currentKey();
    const ctx = (key && channelCtxBySession.get(key)) || { channelId: '', playlistId: '' };
    menuRevision++;
    activeMenuKind = kind;

    if (kind === 'channel') {
      const items = [
        `<button type="button" class="command-option effort-option" aria-pressed="${!ctx.channelId}" data-pick-channel=""><span>无</span></button>`,
        ...channelsCatalog.map(ch => {
          const id = ch.id || ch.channel_id || '';
          const name = ch.name || id;
          return `<button type="button" class="command-option effort-option" aria-pressed="${ctx.channelId === id}" data-pick-channel="${escapeHtml(id)}"><span>${escapeHtml(name)}</span></button>`;
        }),
      ];
      channelMenu.innerHTML = items.join('');
    } else if (kind === 'playlist') {
      if (!ctx.channelId) {
        closeChannelMenu();
        return;
      }
      const pls = playlistsCache.get(ctx.channelId) || [];
      const items = [
        `<button type="button" class="command-option effort-option" aria-pressed="${!ctx.playlistId}" data-pick-playlist=""><span>无</span></button>`,
        ...pls.map(pl => {
          const isPodcast = Boolean(pl.is_podcast || pl.podcast_status === 'enabled');
          const badge = isPodcast ? '<span class="playlist-kind-badge">播客</span>' : '';
          return `<button type="button" class="command-option effort-option" aria-pressed="${ctx.playlistId === pl.id}" data-pick-playlist="${escapeHtml(pl.id)}"><span>${escapeHtml(pl.title)}</span>${badge}</button>`;
        }),
      ];
      channelMenu.innerHTML = items.join('');
    }
    channelMenu.classList.remove('hidden');
  }

  channelBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (channelsUnavailable) return;
    if (isBusy()) return toast('回复中或队列里还有消息，处理完再换频道');
    openChannelMenu('channel');
  });

  playlistBtn?.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (channelsUnavailable) return;
    const key = currentKey();
    const ctx = key && channelCtxBySession.get(key);
    if (!ctx?.channelId) return;
    if (activeMenuKind === 'playlist' && !channelMenu?.classList.contains('hidden')) {
      closeChannelMenu();
      return;
    }
    const isCurrent = captureView();
    const revision = ++menuRevision;
    const cached = playlistsCache.get(ctx.channelId);
    if (!cached || cached.length === 0) {
      await loadPlaylistsForChannel(ctx.channelId, true);
    }
    if (revision === menuRevision && isCurrent() && channelCtxBySession.get(key)?.channelId === ctx.channelId) {
      openChannelMenu('playlist');
    }
  });

  window.addEventListener('fox:video-tools-changed', ({ detail }) => {
    if (detail.enabled) void loadChannelsCatalog(true);
    else {
      catalogRevision++;
      closeChannelMenu();
      channelControls?.classList.add('hidden');
    }
  });

  window.addEventListener('fox:channels-updated', () => {
    void loadChannelsCatalog(true);
  });

  channelMenu?.addEventListener('click', async (e) => {
    const chOpt = e.target.closest('button[data-pick-channel]');
    if (chOpt) {
      const key = currentKey();
      if (!key) {
        toast('请先选择或新建一个会话');
        closeChannelMenu();
        return;
      }
      const cid = chOpt.dataset.pickChannel || '';
      closeChannelMenu();
      const previous = channelCtxBySession.get(key);
      if (cid === (previous?.channelId || '')) return;
      if (isBusy()) return toast('回复中或队列里还有消息，处理完再换频道');
      if (!cid) {
        if (channelCtxBySession.delete(key)) linkTools(CHANNEL_TOOLS, false);
        renderChannelSelectors();
        void persistCurrentMounts();
        return;
      }
      const ch = channelsCatalog.find(c => (c.id || c.channel_id) === cid);
      if (!previous) linkTools(CHANNEL_TOOLS, true);
      channelCtxBySession.set(key, {
        channelId: cid,
        channelName: ch?.name || cid,
        playlistId: '',
        playlistTitle: '',
      });
      renderChannelSelectors();
      void persistCurrentMounts();
      await loadPlaylistsForChannel(cid);
      renderChannelSelectors();
      return;
    }

    const plOpt = e.target.closest('button[data-pick-playlist]');
    if (plOpt) {
      const key = currentKey();
      const ctx = key && channelCtxBySession.get(key);
      closeChannelMenu();
      if (!ctx?.channelId) return;
      const pid = plOpt.dataset.pickPlaylist || '';
      if (pid === (ctx.playlistId || '')) return;
      if (isBusy()) return toast('回复中或队列里还有消息，处理完再换播放列表');
      const pls = playlistsCache.get(ctx.channelId) || [];
      const pl = pls.find(p => p.id === pid);
      channelCtxBySession.set(key, { ...ctx, playlistId: pid, playlistTitle: pl?.title || '' });
      renderChannelSelectors();
      void persistCurrentMounts();
    }
  });

  document.addEventListener('click', (e) => {
    if (!channelMenu || channelMenu.classList.contains('hidden')) return;
    if (e.target.closest('.session-channel-controls')) return;
    closeChannelMenu();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && channelMenu && !channelMenu.classList.contains('hidden')) {
      closeChannelMenu();
    }
  });

  void loadChannelsCatalog();
  return {
    hydrate(key, mounts) {
      const contexts = mounts?.contexts;
      const channel = contexts && Object.hasOwn(contexts, 'channel-bridge') ? contexts['channel-bridge'] : mounts?.channel;
      if (channel?.channelId) channelCtxBySession.set(key, { ...channel });
      else channelCtxBySession.delete(key);
    },
    patch: key => ({ contexts: { 'channel-bridge': channelCtxBySession.get(key) ?? null } }),
    migrate(fromKey, toKey) {
      const channel = channelCtxBySession.get(fromKey);
      if (channel) channelCtxBySession.set(toKey, channel);
      channelCtxBySession.delete(fromKey);
    },
    render: renderChannelSelectors,
  };
}
