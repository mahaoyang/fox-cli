import { channelPlaylistId, MAX_CHANNEL_PLAYLISTS, normalizeChannelMount } from '../../../shared/contracts/channel-mount.js';
import { api } from '../../modules/api.js';
import { channelAvatar } from './channel-avatar.js';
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
const CHANNEL_TOOLS = ['builtin:compshare-cli', 'builtin:xiangongyun', 'builtin:fish-audio', 'builtin:elevenlabs', 'builtin:media-postprocess', 'video-studio', 'assets-downloader', 'demo-recorder', 'local:github-radar'];

export function bindChannelMount({ $, toast, currentKey, persistCurrentMounts, linkTools, captureView, isBusy }) {
  mountChannelControls();
  const channelControls = $('.session-channel-controls');
  const channelBtn = $('#session-channel-btn');
  let channelFace;
  const playlistBtn = $('#session-playlist-btn');
  const channelMenu = $('#session-channel-menu');
  let activeMenuKind = ''; // '' | 'channel' | 'playlist'
  let channelsLoaded = false;
  let channelsUnavailable = false;
  let channelsCatalog = [];
  const channelCtxBySession = new Map();
  let catalogRevision = 0;
  let menuRevision = 0;
  let menuIsCurrent;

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
        closeChannelMenu();
        channelControls?.classList.add('hidden');
        return;
      }
      channelsUnavailable = false;
      channelsLoaded = true;
      channelsCatalog = Array.isArray(res?.channels)
        ? res.channels.filter(channel => channel.status !== 'archived' && channel.status !== 'disconnected')
        : [];
      if (channelsCatalog.length === 0) closeChannelMenu();
      channelControls?.classList.toggle('hidden', channelsCatalog.length === 0);
      renderChannelSelectors();
    } catch {
      if (revision !== catalogRevision) return;
      channelsUnavailable = true;
      channelsCatalog = [];
      closeChannelMenu();
      channelControls?.classList.add('hidden');
    }
  }

  function closeChannelMenu() {
    menuRevision++;
    activeMenuKind = '';
    menuIsCurrent = undefined;
    if (channelMenu) {
      channelMenu.classList.add('hidden');
      channelMenu.innerHTML = '';
    }
  }

  function renderChannelSelectors() {
    if (menuIsCurrent && !menuIsCurrent()) closeChannelMenu();
    if (!channelBtn || !playlistBtn) return;
    const key = currentKey();
    const ctx = (key && channelCtxBySession.get(key)) || { channelId: '', channelName: '', playlists: [] };

    const chLabel = ctx.channelId ? (ctx.channelName || ctx.channelId) : '';
    const current = channelsCatalog.find(ch => (ch.id || ch.channel_id) === ctx.channelId);
    const face = ctx.channelId ? channelAvatar(current, chLabel)
      : '<svg class="lucide yt-icon" aria-hidden="true"><use href="/icons.svg#youtube"></use></svg>';
    if (channelFace !== face) {
      channelBtn.innerHTML = face;
      channelFace = face;
    }
    channelBtn.setAttribute('aria-label', chLabel ? `当前会话频道：${chLabel}，点击切换` : '关联频道');
    channelBtn.classList.toggle('is-active', Boolean(ctx.channelId));
    channelBtn.title = chLabel ? `当前会话频道：${chLabel}（点击切换）` : '选择当前会话关联的频道（选中后自动加载 channel-bridge）';

    const selected = ctx.channelId ? ctx.playlists : [];
    const plLabel = selected.length ? `${selected[0].title}${selected.length > 1 ? ` +${selected.length - 1}` : ''}` : '';
    const plLabelEl = playlistBtn.querySelector('.session-playlist-label');
    if (plLabelEl) plLabelEl.textContent = plLabel;
    else playlistBtn.textContent = plLabel || '列表';
    playlistBtn.title = selected.length
      ? `本期默认投放：${selected.map(item => item.title).join('、')}`
      : '选择本期默认投放的播放列表';
    playlistBtn.disabled = !ctx.channelId;
    playlistBtn.classList.toggle('is-active', selected.length > 0);
  }

  function playlistRows(ctx, known) {
    const selected = new Set(ctx.playlists.map(item => item.id));
    const rows = new Map();
    for (const pl of known || []) {
      const id = channelPlaylistId(pl?.id);
      if (id) rows.set(id, { id, title: pl.title || id, available: true, badge: pl.is_podcast || pl.podcast_status === 'enabled' ? '播客' : '' });
    }
    // Keep missing selections visible so they can still be cleared.
    for (const item of ctx.playlists) {
      if (!rows.has(item.id)) rows.set(item.id, { ...item, badge: known ? '未列出' : '' });
    }
    const options = [...rows.values()].map(pl => `<label class="session-playlist-row"><span class="session-playlist-title" title="${escapeHtml(pl.title)}">${escapeHtml(pl.title)}</span>${pl.badge ? `<span class="playlist-kind-badge">${pl.badge}</span>` : ''}<input type="checkbox" role="switch" data-pick-playlist="${escapeHtml(pl.id)}" data-title="${escapeHtml(pl.title)}"${pl.available ? '' : ' data-remove-only'}${selected.has(pl.id) ? ' checked' : ''} /></label>`);
    const note = !known ? '读取播放列表失败，请重新打开重试'
      : rows.size ? '本期默认投放，可在对话里改' : '没有播放列表';
    return options.join('') + `<span class="session-playlist-note" role="status">${note}</span>`;
  }

  function openChannelMenu(kind, key, channelId) {
    if (!channelMenu) return false;
    if (activeMenuKind === kind) {
      closeChannelMenu();
      return false;
    }
    const isViewCurrent = captureView();
    menuIsCurrent = () => isViewCurrent() && currentKey() === key
      && channelCtxBySession.get(key)?.channelId === channelId;
    menuRevision++;
    activeMenuKind = kind;
    channelMenu.classList.remove('hidden');
    return true;
  }

  channelBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (channelsUnavailable) return;
    if (isBusy()) return toast('回复中或队列里还有消息，处理完再换频道');
    const key = currentKey();
    const channelId = channelCtxBySession.get(key)?.channelId;
    if (!openChannelMenu('channel', key, channelId)) return;
    channelMenu.innerHTML = [
      `<button type="button" class="command-option effort-option" aria-pressed="${!channelId}" data-pick-channel=""><span>无</span></button>`,
      ...channelsCatalog.map(ch => {
        const id = ch.id || ch.channel_id || '';
        return `<button type="button" class="command-option effort-option" aria-pressed="${channelId === id}" data-pick-channel="${escapeHtml(id)}">${channelAvatar(ch, ch.name || id)}<span>${escapeHtml(ch.name || id)}</span></button>`;
      }),
    ].join('');
  });

  playlistBtn?.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (channelsUnavailable) return;
    const key = currentKey();
    const ctx = channelCtxBySession.get(key);
    if (!ctx || !openChannelMenu('playlist', key, ctx.channelId)) return;
    const revision = menuRevision;
    channelMenu.innerHTML = '<span class="session-playlist-note" role="status">正在读取播放列表…</span>';
    let known;
    try {
      // The bridge owns the catalog cache, including confirmed empty lists.
      const res = await api(`/api/channels/${encodeURIComponent(ctx.channelId)}/playlists`, 'GET', undefined, { timeout: 65000, retry: false });
      if (Array.isArray(res?.playlists)) known = res.playlists;
    } catch {
      // Keep saved choices available for removal when the catalog cannot be read.
    }
    if (revision === menuRevision && menuIsCurrent?.()) {
      channelMenu.innerHTML = playlistRows(channelCtxBySession.get(key), known);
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
    closeChannelMenu();
    void loadChannelsCatalog(true);
  });

  channelMenu?.addEventListener('click', (e) => {
    const chOpt = e.target.closest('button[data-pick-channel]');
    if (chOpt && menuIsCurrent?.()) {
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
        playlists: [],
      });
      renderChannelSelectors();
      void persistCurrentMounts();
    }
  });

  // Playlists are only a default for this video, so they can change while a reply runs;
  // the next message carries the new choice.
  channelMenu?.addEventListener('change', (e) => {
    const input = e.target.closest('input[data-pick-playlist]');
    const key = currentKey();
    const ctx = key && channelCtxBySession.get(key);
    if (!input || !ctx || !menuIsCurrent?.()) return;
    const playlists = ctx.playlists.filter(item => item.id !== input.dataset.pickPlaylist);
    if (input.checked) {
      if (playlists.length >= MAX_CHANNEL_PLAYLISTS) {
        input.checked = false;
        return toast(`最多选 ${MAX_CHANNEL_PLAYLISTS} 个播放列表`);
      }
      playlists.push({ id: input.dataset.pickPlaylist, title: input.dataset.title });
    }
    channelCtxBySession.set(key, normalizeChannelMount({ ...ctx, playlists }));
    if (!input.checked && input.hasAttribute('data-remove-only')) {
      input.disabled = true;
    }
    renderChannelSelectors();
    void persistCurrentMounts();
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
      const normalized = normalizeChannelMount(channel);
      if (normalized) channelCtxBySession.set(key, normalized);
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
