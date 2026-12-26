import { createPlaylistPanel } from './playlists.js';
import { api } from '../../core/api.js';
import { mountChannelDialogs } from './channel-view.js';
import { bindChannelComments } from './channel-comments.js';
import { bindChannelBundleUi } from './channel-bundle-ui.js';
import { confirmAction, esc } from '../../ui/dom.js';
import { createTabSwitcher } from '../../ui/selection-slide.js';
import { createAssetPanel } from './asset-panel.js';
import { cleanupFiles, cleanupSummary, runCleanupAction } from './cleanup.js';
import { createPlatformKeys } from './platform-keys.js';
import { bindChannelLanguages } from './channel-languages.js';
import { channelCard } from './channel-card.js';
import { createChannelProxy } from './channel-proxy.js';
import { createChannelVoice } from './channel-voice.js';
export { bindChannelMount } from './channel-mount.js';

export function setupChannels({ $, toast, fishAudio = false, elevenLabs = false }) {
  mountChannelDialogs();
  const modal = $('#channels-modal');
  const openBtn = $('#channels-open');
  const closeBtn = $('#channels-close');
  if (!modal || !openBtn) return;
  const comments = bindChannelComments($('#channel-comments-modal'), modal);

  const languages = bindChannelLanguages(modal);
  const statusNote = $('#channels-status-note');
  const credsBadges = $('#channels-creds-badges');
  const gotoKeysBtn = $('#channels-goto-keys');
  const panelAssets = $('#channels-panel-assets');
  const tabBtns = Array.from(modal.querySelectorAll('.channel-platform-tab[data-tab]'));

  // Connect channel controls
  const connectBtn = $('#channel-connect-btn');
  const listEl = $('#channels-list');

  let currentStatus = null;
  let statusRevision = 0;
  const pollTimers = new Map();
  const expandedEpisodes = new Map();
  const episodePageSize = 30;
  async function loadEpisodePage(id, previous) {
    const offset = previous?.rows.length || 0;
    const page = await api(`/api/channels/${encodeURIComponent(id)}/episodes?limit=${episodePageSize + 1}&offset=${offset}`);
    return {
      rows: [...(previous?.rows || []), ...page.slice(0, episodePageSize)],
      hasMore: page.length > episodePageSize,
    };
  }
  const playlistPanel = createPlaylistPanel({
    api, listEl, render, toast, confirmAction, updated: () => window.dispatchEvent(new CustomEvent('fox:channels-updated')),
  });
  const proxyPanel = createChannelProxy({ listEl, render, refreshStatus, toast });
  const voicePanel = createChannelVoice({ listEl, render, refreshStatus, toast });

  const showTab = createTabSwitcher(tabBtns, {
    activeClass: 'active',
    key: button => button.dataset.tab,
    panel: id => $(`#channels-panel-${id}`),
    onSelect: id => { if (id === 'assets') void assets.refresh(); },
  });
  gotoKeysBtn?.addEventListener('click', () => showTab('keys'));

  const clearPoll = (channelId) => {
    const timer = pollTimers.get(channelId);
    if (timer) {
      clearInterval(timer);
      pollTimers.delete(channelId);
    }
  };

  const clearAllPolls = () => {
    for (const timer of pollTimers.values()) clearInterval(timer);
    pollTimers.clear();
  };

  let channelDialogRevision = 0;
  const closeModal = () => {
    channelDialogRevision++;
    statusRevision++;
    assets.invalidate();
    bundleUi.closeAll();
    languages.close();
    comments.close();
    voicePanel.stopPreview();
    assets.closeDialog();
    modal.classList.add('hidden');
    clearAllPolls();
  };

  async function refreshStatus() {
    const revision = ++statusRevision;
    statusNote.textContent = '正在加载频道桥接状态…';
    try {
      const status = await api('/api/channels/status');
      if (revision !== statusRevision) return;
      currentStatus = status;
      render();
    } catch (error) {
      if (revision === statusRevision) statusNote.textContent = `加载失败：${error.message || error}`;
    }
  }

  function startAuthPoll(channelId) {
    clearPoll(channelId);
    let checking = false;
    const timer = setInterval(async () => {
      if (modal.classList.contains('hidden')) {
        clearPoll(channelId);
        return;
      }
      if (checking) return;
      checking = true;
      try {
        const res = await api(`/api/channels/${encodeURIComponent(channelId)}/auth`);
        if (pollTimers.get(channelId) !== timer) return;
        if (res.authJob?.status === 'done') {
          clearPoll(channelId);
          toast(`频道 ${channelId} 授权成功`);
          await refreshStatus();
        } else if (res.authJob?.status === 'error' || res.authJob?.status === 'cancelled') {
          clearPoll(channelId);
          await refreshStatus();
        } else if (res.authJob?.authUrl && !currentStatus?.channels?.find(ch =>
          (ch.channel_id || ch.id) === channelId)?.authJob?.authUrl) {
          await refreshStatus();
        }
      } catch {
        // ignore transient poll errors
      } finally {
        checking = false;
      }
    }, 1000);
    pollTimers.set(channelId, timer);
  }

  const assets = createAssetPanel({ panel: panelAssets, toast, getStatus: () => currentStatus });
  const platformKeys = createPlatformKeys({ toast, refreshStatus });
  const bundleUi = bindChannelBundleUi({
    $,
    toast,
    getStatus: () => currentStatus,
    getStatusNote: () => statusNote.textContent,
    getDialogRevision: () => channelDialogRevision,
    refreshStatus,
  });

  function clearChannel(id) {
    clearPoll(id);
    playlistPanel.close(id);
    expandedEpisodes.delete(id);
    proxyPanel.close(id);
    voicePanel.close(id);
  }

  function render() {
    if (!currentStatus) return;
    const { manifest, installError, credentials, channels } = currentStatus;

    if (installError) {
      statusNote.textContent = `组件初始化异常：${installError}`;
    } else if (manifest) {
      statusNote.textContent = `已就绪 · ${manifest.name} v${manifest.version}`;
    } else {
      statusNote.textContent = '';
    }

    credsBadges.innerHTML = [
      `<span class="status-badge ${credentials?.youtubeApiKeyConfigured ? 'ok' : 'warn'}">YouTube API Key ${credentials?.youtubeApiKeyConfigured ? '已启用' : '未配置'}</span>`,
      `<span class="status-badge ${credentials?.youtubeClientSecretConfigured ? 'ok' : 'warn'}">OAuth Secret ${credentials?.youtubeClientSecretConfigured ? '已启用' : '未配置'}</span>`,
    ].join(' ');

    platformKeys.render(credentials?.platformKeys || []);
    assets.syncChannels(channels || []);

    if (!channels || !channels.length) {
      listEl.innerHTML = '<p class="settings-note">还没有频道。新建频道并保存代理后，即可获取授权链接。</p>';
      return;
    }

    listEl.innerHTML = channels.map(ch => {
      const id = ch.channel_id || ch.id || '';
      if (ch.authJob?.status === 'pending' && !pollTimers.has(id)) startAuthPoll(id);
      return channelCard(ch, {
        id, episodePage: expandedEpisodes.get(id), playlists: playlistPanel.get(id),
        proxyOpen: proxyPanel.isOpen(id), voiceOpen: voicePanel.isOpen(id), fishAudio, elevenLabs,
      });
    }).join('');
  }

  connectBtn?.addEventListener('click', async () => {
    const name = await confirmAction({
      title: '新建频道',
      confirmLabel: '创建并配置代理',
      body: '<p>创建本地频道后，先保存并启用代理，再进行首次授权。</p><label>频道名称 <input type="text" data-channel-name></label>',
      collect: modal => modal.querySelector('[data-channel-name]').value.trim(),
    });
    if (name === false) return;
    if (!name) { toast('请输入频道名称'); return; }
    connectBtn.disabled = true;
    try {
      const { id: channelId } = await api('/api/channels', 'POST', { name });
      proxyPanel.open(channelId);
      await refreshStatus();
      listEl.querySelector(`textarea[data-proxy-uri="${CSS.escape(channelId)}"]`)?.focus();
    } catch (error) {
      toast(error);
    } finally {
      connectBtn.disabled = false;
    }
  });

  listEl?.addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const id = btn.dataset.id;

    if (action === 'languages') {
      const channel = currentStatus?.channels?.find(ch => (ch.channel_id || ch.id) === id);
      const episode = expandedEpisodes.get(id)?.rows.find(ep => String(ep.id) === btn.dataset.episode);
      return languages.open(btn, episode?.title || channel?.name || id);
    }

    if (action === 'video-comments') {
      const videoId = btn.dataset.videoId;
      const channel = currentStatus?.channels?.find(ch => (ch.channel_id || ch.id) === id);
      const episode = expandedEpisodes.get(id)?.rows.find(ep => ep.youtube_video_id === videoId);
      if (channel?.authorized && episode) {
        comments.open({ channelId: id, videoId, title: episode.title || videoId, channelName: channel.name || id, opener: btn });
      }
      return;
    }

    if (action === 'rename') {
      const endpoint = `/api/channels/${encodeURIComponent(id)}`;
      btn.disabled = true;
      try {
        const channel = currentStatus?.channels?.find(ch => (ch.channel_id || ch.id) === id);
        const result = await confirmAction({
          title: '修改频道名称',
          confirmLabel: '保存',
          body: `<div class="channel-rename-heading">
            <label for="channel-rename-input">频道名称</label>
            ${channel?.authorized ? '<button type="button" class="compact-action" data-confirm-choice="sync-name" title="用 YouTube 上的频道名称和头像更新本地">同步名称和头像</button>' : ''}
          </div><input id="channel-rename-input" type="text" value="${esc(channel?.name || id)}">`,
          collect: modal => ({ name: modal.querySelector('#channel-rename-input').value.trim() }),
        });
        if (result === false) return;
        if (result === 'sync-name') {
          const synced = await api(`${endpoint}/sync-name`, 'POST');
          toast(synced.status !== 'active' ? '频道已失联，请重新授权'
            : synced.avatarSynced ? `频道名称和头像已同步：${synced.name}`
              : `频道名称已同步：${synced.name}；头像没有取到，可稍后再试`);
        } else {
          if (!result.name) { toast('请输入频道名称'); return; }
          await api(endpoint, 'PATCH', { name: result.name });
          toast('频道名称已更新');
        }
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'copy-auth') {
      try {
        await navigator.clipboard.writeText(btn.dataset.url || '');
        toast('授权链接已复制');
      } catch {
        toast('复制失败，请在授权链接框中手动复制');
      }
      return;
    }

    if (action.startsWith('voice-')) return voicePanel.handle(btn, id, action);
    if (action.startsWith('proxy-')) return proxyPanel.handle(btn, id, action);

    if (action === 'auth') {
      btn.disabled = true;
      try {
        await api(`/api/channels/${encodeURIComponent(id)}/auth`, 'POST');
        startAuthPoll(id);
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'cancel-auth') {
      clearPoll(id);
      try {
        await api(`/api/channels/${encodeURIComponent(id)}/auth`, 'DELETE');
        toast('已取消授权');
        await refreshStatus();
      } catch (error) {
        toast(error);
      }
      return;
    }

    if (action === 'sync') {
      const oldText = btn.textContent;
      btn.disabled = true;
      btn.textContent = '同步中…';
      try {
        const res = await api(`/api/channels/${encodeURIComponent(id)}/sync`, 'POST', { maxResults: 50 });
        const count = Array.isArray(res) ? res.length : null;
        toast(count === 0 ? '未获取到公开视频'
          : count ? `同步完成，共获取 ${count} 条视频记忆` : '频道往期视频同步完成');
        if (expandedEpisodes.has(id)) {
          const previous = expandedEpisodes.get(id);
          const page = await loadEpisodePage(id);
          if (expandedEpisodes.get(id) === previous) expandedEpisodes.set(id, page);
        }
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
        btn.textContent = oldText;
      }
      return;
    }

    if (action === 'verify') {
      btn.disabled = true;
      try {
        const result = await api(`/api/channels/${encodeURIComponent(id)}/verify`, 'POST');
        toast(result.status === 'active' ? '频道授权有效' : '频道已失联，请重新授权');
      } catch (error) {
        toast(error);
      } finally {
        await refreshStatus();
        btn.disabled = false;
      }
      return;
    }

    if (action === 'purge') {
      await runCleanupAction(btn, toast, async () => {
        const endpoint = `/api/channels/${encodeURIComponent(id)}/purge`;
        const plan = await api(endpoint);
        const history = Object.values(plan.history).reduce((total, count) => total + count, 0);
        if (!await confirmAction({ title: '永久清理频道', confirmLabel: '永久清理', danger: true, body:
          `<p>${esc(id)} 将删除 ${history} 条历史记录、${plan.assets.length} 条素材登记和 ${plan.files.length} 份托管副本。</p>${cleanupFiles(plan.files)}` })) return;
        const result = await api(endpoint, 'POST', { confirmation: plan.confirmation });
        clearChannel(id);
        toast(cleanupSummary(result));
        await refreshStatus();
        if (panelAssets && !panelAssets.classList.contains('hidden')) await assets.refresh();
      });
      return;
    }

    if (action === 'delete') {
      if (!await confirmAction({ title: '解绑并归档频道', confirmLabel: '解绑并归档',
        body: '<p>本地历史和素材文件会保留，频道专属素材将进入待认领。</p>' })) return;
      clearPoll(id);
      btn.disabled = true;
      try {
        const result = await api(`/api/channels/${encodeURIComponent(id)}`, 'DELETE');
        clearChannel(id);
        toast(`频道已归档，${result.unassigned_assets || 0} 项素材待认领。${result.warnings?.length ? '有凭据文件未能清理。' : ''}`);
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'episodes' || action === 'more-episodes') {
      const previous = expandedEpisodes.get(id);
      if (action === 'episodes' && previous) {
        expandedEpisodes.delete(id);
        render();
        return;
      }
      btn.disabled = true;
      try {
        const page = await loadEpisodePage(id, previous);
        if (expandedEpisodes.get(id) !== previous) return;
        expandedEpisodes.set(id, page);
        render();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'playlists' || action.startsWith('playlist-')) return playlistPanel.handle(btn, id, action);

    if (action === 'goto-assets') {
      assets.focusChannel(id);
      showTab('assets');
      return;
    }
  });

  openBtn.addEventListener('click', () => {
    currentStatus = null;
    modal.classList.remove('hidden');
    refreshStatus();
  });
  window.addEventListener('fox:video-tools-changed', ({ detail }) => {
    if (detail.enabled) return;
    closeModal();
  });
  closeBtn.onclick = closeModal;
  modal.querySelector('.modal-backdrop').onclick = closeModal;
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || modal.classList.contains('hidden')) return;
    if (languages.dismiss() || comments.close() || bundleUi.dismissTopSubDialog()) return;
    if (!assets.closeDialog()) closeModal();
  });
}
