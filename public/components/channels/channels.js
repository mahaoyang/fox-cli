import { createPlaylistPanel } from './playlists.js';
import { api } from '../../core/api.js';
import { mountChannelDialogs } from './channel-view.js';
import { bindChannelComments } from './channel-comments.js';
import { bindChannelBundleUi } from './channel-bundle-ui.js';
import { confirmAction, esc } from '../../ui/dom.js';
import { createAssetPanel } from './asset-panel.js';
import { cleanupFiles, cleanupSummary, runCleanupAction } from './cleanup.js';
import { PLATFORM_LABELS, createPlatformKeys } from './platform-keys.js';
import { channelAvatar } from './channel-avatar.js';
import { extractChannelProxyNodes, parseChannelProxy } from '../../../shared/policies/proxy-config.js';
export { bindChannelMount } from './channel-mount.js';

export function setupChannels({ $, toast, fishAudio = false, elevenLabs = false }) {
  mountChannelDialogs();
  const modal = $('#channels-modal');
  const openBtn = $('#channels-open');
  const closeBtn = $('#channels-close');
  if (!modal || !openBtn) return;
  const comments = bindChannelComments($('#channel-comments-modal'), modal);

  const statusNote = $('#channels-status-note');
  const credsBadges = $('#channels-creds-badges');
  const gotoKeysBtn = $('#channels-goto-keys');
  const panelChannels = $('#channels-panel-channels');
  const panelAssets = $('#channels-panel-assets');
  const panelKeys = $('#channels-panel-keys');
  const tabBtns = Array.from(modal.querySelectorAll('.channel-platform-tab[data-tab]'));

  // Connect channel controls
  const connectBtn = $('#channel-connect-btn');
  const listEl = $('#channels-list');

  let currentStatus = null;
  let statusRevision = 0;
  let activeTab = 'channels';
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
  const expandedProxies = new Set();  // channelId
  const expandedVoices = new Set();   // channelId
  let previewRequest, activePreviewAudio;
  function stopPreview() {
    previewRequest?.abort();
    previewRequest = null;
    if (!activePreviewAudio) return;
    activePreviewAudio.pause();
    URL.revokeObjectURL(activePreviewAudio.src);
    activePreviewAudio = null;
  }

  const switchTab = (tab) => {
    activeTab = tab;
    tabBtns.forEach(btn => {
      const isCurrent = btn.dataset.tab === tab;
      btn.classList.toggle('active', isCurrent);
      btn.setAttribute('aria-selected', isCurrent ? 'true' : 'false');
    });
    panelChannels.classList.toggle('hidden', tab !== 'channels');
    panelAssets?.classList.toggle('hidden', tab !== 'assets');
    panelKeys.classList.toggle('hidden', tab !== 'keys');
    if (tab === 'assets') void assets.refresh();
  };

  tabBtns.forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  gotoKeysBtn?.addEventListener('click', () => switchTab('keys'));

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
    comments.close();
    stopPreview();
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
      const authJob = ch.authJob;
      const isPending = authJob?.status === 'pending';
      const episodePage = expandedEpisodes.get(id);
      const episodes = episodePage?.rows;
      const playlists = playlistPanel.get(id);
      const proxyOpen = expandedProxies.has(id);
      const voiceOpen = expandedVoices.has(id);
      const proxy = ch.proxy;
      const voice = ch.voice;
      const needsProxy = !ch.oauth_token_path && (!proxy?.configured || !proxy.enabled);
      if (isPending && !pollTimers.has(id)) startAuthPoll(id);

      return `
        <div class="channel-card" data-channel-id="${esc(id)}">
          <div class="channel-card-head">
            <div class="channel-card-info">
              <div class="channel-card-title">
                ${channelAvatar(ch, ch.name || id)}
                <b title="${esc([id, ch.youtube_channel_id !== id && ch.youtube_channel_id, ch.language].filter(Boolean).join(' · '))}">${esc(ch.name || id)}</b>
                <span class="status-badge">${esc(PLATFORM_LABELS[ch.platform] || ch.platform || 'YouTube')}</span>
                <span class="status-badge ${ch.authorized ? 'ok' : 'warn'}">${ch.status === 'archived' ? '已归档' : ch.status === 'disconnected' ? '已失联' : ch.authorized ? '已授权' : '未授权'}</span>
                ${proxy?.configured ? `<span class="status-badge ${proxy.enabled ? 'ok' : 'warn'}" title="${esc(proxy.label || '')}">代理${proxy.enabled ? '已开' : '已停'}</span>` : ''}
                ${(voice?.voiceId || voice?.referenceId) ? `<span class="status-badge ok" title="${esc(voice.provider === 'elevenlabs' ? 'ElevenLabs' : 'Fish Audio')}: ${esc(voice.voiceId || voice.referenceId)}">音色</span>` : ''}
              </div>
            </div>
            <div class="channel-card-actions">
              <button class="compact-action" data-action="rename" data-id="${esc(id)}" ${isPending ? 'disabled' : ''}>改名</button>
              ${ch.authorized ? `<button class="compact-action" data-action="sync" data-id="${esc(id)}" title="立即拉取最近 50 条公开视频，只更新本地记忆">同步往期</button>` : ''}
              <button class="compact-action" data-action="episodes" data-id="${esc(id)}" title="查看已同步的往期视频记忆">${episodes ? '收起' : '记忆'}</button>
              ${ch.authorized ? `<button class="compact-action" data-action="playlists" data-id="${esc(id)}" title="管理频道播放列表">${playlists ? '收起列表' : '播放列表'}</button>` : ''}
              <button class="compact-action" data-action="goto-assets" data-id="${esc(id)}" title="查看该频道 IP 素材">素材</button>
              ${(fishAudio || elevenLabs) ? `<button class="compact-action" data-action="voice-toggle" data-id="${esc(id)}" title="配置频道配音音色">音色</button>` : ''}
              <button class="compact-action" data-action="proxy-toggle" data-id="${esc(id)}" title="配置频道代理">${needsProxy ? '先配置代理' : '代理'}</button>
              ${needsProxy || isPending ? '' : `<button class="compact-action" data-action="auth" data-id="${esc(id)}" title="${ch.authorized ? '重新进行 OAuth 授权' : '进行 OAuth 授权登录'}">${ch.authorized ? '重授' : '授权'}</button>`}
              ${ch.authorized ? `<button class="compact-action" data-action="verify" data-id="${esc(id)}">检查授权</button>` : ''}
              ${ch.status === 'archived'
                ? `<button class="compact-action danger" data-action="purge" data-id="${esc(id)}">永久清理</button>`
                : `<button class="compact-action" data-action="delete" data-id="${esc(id)}">解绑并归档</button>`}
            </div>
          </div>
          ${playlists ? `
            <div class="channel-episodes">
              <div class="channel-proxy-row" style="margin-bottom:8px">
                <input type="text" data-playlist-title="${esc(id)}" placeholder="新建播放列表标题" />
                <select data-playlist-privacy="${esc(id)}" class="channel-inline-select">
                  <option value="public">公开</option>
                  <option value="unlisted">不公开列出</option>
                  <option value="private">私享</option>
                </select>
                <button class="compact-action" data-action="playlist-create" data-id="${esc(id)}">新建</button>
                <button class="compact-action" data-action="playlist-refresh" data-id="${esc(id)}" title="从 YouTube 重新拉取播放列表并更新缓存">刷新</button>
              </div>
              ${playlists.length ? playlists.map(pl => `
                <div class="channel-episode-item">
                  <span><b>${esc(pl.title)}</b>${(pl.is_podcast || pl.podcast_status === 'enabled') ? ' <span class="playlist-kind-badge">播客</span>' : ''} · <code>${esc(pl.id)}</code> · ${pl.item_count ?? 0} 个视频</span>
                  <span style="display:inline-flex;gap:6px;flex-shrink:0">
                    <button class="compact-action" data-action="playlist-copy" data-id="${esc(id)}" data-playlist-id="${esc(pl.id)}">复制ID</button>
                    <button class="compact-action danger" data-action="playlist-delete" data-id="${esc(id)}" data-playlist-id="${esc(pl.id)}">删除</button>
                  </span>
                </div>
              `).join('') : '<p class="settings-note" style="margin:4px 0">该频道还没有播放列表。</p>'}
            </div>
          ` : ''}
          ${voiceOpen ? (() => {
            const voiceProvider = (voice?.provider === 'elevenlabs' && elevenLabs) || (!fishAudio && elevenLabs) ? 'elevenlabs' : 'fish-audio';
            const voiceRef = voice?.voiceId || voice?.referenceId || '';
            const voiceModels = voiceProvider === 'elevenlabs'
              ? ['eleven_multilingual_v2', 'eleven_flash_v2_5', 'eleven_turbo_v2_5']
              : ['s1', 'speech-1.6'];
            const currentModel = voiceModels.includes(voice?.model) ? voice.model : voiceModels[0];
            return `
            <div class="channel-proxy-box">
              <p class="settings-note">配置该频道的默认配音音色 ID，随频道备份迁移；API Key 在设置 → 云厂商中统一管理。</p>
              <div class="channel-proxy-row" style="margin-top:6px">
                <select data-voice-provider="${esc(id)}" class="channel-inline-select" aria-label="配音引擎">
                  ${fishAudio ? `<option value="fish-audio" ${voiceProvider === 'fish-audio' ? 'selected' : ''}>Fish Audio</option>` : ''}
                  ${elevenLabs ? `<option value="elevenlabs" ${voiceProvider === 'elevenlabs' ? 'selected' : ''}>ElevenLabs</option>` : ''}
                </select>
                <input type="text" data-voice-ref="${esc(id)}" value="${esc(voiceRef)}" placeholder="${voiceProvider === 'elevenlabs' ? 'ElevenLabs 音色 ID（voice_id）' : 'Fish Audio 音色 ID（reference_id）'}" style="flex:1;min-width:180px" />
                <select data-voice-model="${esc(id)}" class="channel-inline-select" aria-label="配音模型">
                  ${voiceModels.map(m => `<option value="${m}" ${currentModel === m ? 'selected' : ''}>${m}</option>`).join('')}
                </select>
                <button type="button" class="outline-button small" data-action="voice-preview" data-id="${esc(id)}">试听</button>
                <button type="button" class="primary-button small" data-action="voice-save" data-id="${esc(id)}">保存</button>
                ${voiceRef ? `<button type="button" class="outline-button small" data-action="voice-clear" data-id="${esc(id)}">清除</button>` : ''}
              </div>
            </div>
          `;
          })() : ''}
          ${proxyOpen ? `
            <div class="channel-proxy-box" data-proxy-drop="${esc(id)}">
              <p class="settings-note">此代理仅用于该频道访问 YouTube，不影响 Agent 的网络。</p>
              ${proxy?.configured ? `<div class="settings-note" style="margin:0 0 6px">当前：<code>${esc(proxy.label || '已配置')}</code>（通过 sing-box 运行，失败或暂停均阻止直连）</div>` : ''}
              <textarea rows="2" data-proxy-uri="${esc(id)}" placeholder="${proxy?.configured ? '留空保留当前代理；粘贴 hy2://、ss:// 或拖入 sing-box JSON 替换（自动优先 hy2 > ss > 其他）' : '粘贴 hy2://、ss://、http(s)://、socks5:// 或拖入 sing-box JSON（自动优先 hy2 > ss > 其他）'}"></textarea>
              <input type="file" accept=".json,application/json" data-proxy-file="${esc(id)}" hidden />
              <select data-proxy-nodes="${esc(id)}" class="channel-inline-select hidden" style="margin-top:6px;width:100%" aria-label="选择代理节点"></select>
              <div class="channel-proxy-row" style="margin-top:6px">
                <button type="button" class="outline-button small" data-action="proxy-import-file" data-id="${esc(id)}">导入 JSON</button>
                <label class="checkbox-label inline-switch"><input type="checkbox" role="switch" data-proxy-enabled="${esc(id)}" ${proxy?.enabled !== false ? 'checked' : ''} /> 启用</label>
                <button class="primary-button small" data-action="proxy-save" data-id="${esc(id)}">保存代理</button>
                ${proxy?.configured ? `<button class="outline-button small" data-action="proxy-clear" data-id="${esc(id)}">清除</button>` : ''}
              </div>
            </div>
          ` : ''}
          ${isPending ? `
            <div class="channel-auth-box">
              <div><b>复制链接到浏览器完成授权</b></div>
              ${authJob.authUrl ? `<input class="channel-auth-url" aria-label="授权链接" type="text" readonly value="${esc(authJob.authUrl)}">` : '<span class="settings-note">正在生成授权链接…</span>'}
              <div class="channel-actions-row" style="margin-top:0">
                ${authJob.authUrl ? `<button class="secondary-button small" data-action="copy-auth" data-url="${esc(authJob.authUrl)}">复制授权链接</button>` : ''}
                <button class="outline-button small" data-action="cancel-auth" data-id="${esc(id)}">取消授权</button>
              </div>
            </div>
          ` : ''}
          ${authJob?.status === 'error' && authJob.error ? `<div class="form-error">${esc(authJob.error)}</div>` : ''}
          ${episodes ? `
            <div class="channel-episodes">
              <div class="channel-episodes-summary">
                <span>已同步 <b>${episodes.length}</b> 条往期视频</span>
                ${ch.youtube_channel_id ? `<span>频道 ID: <code>${esc(ch.youtube_channel_id)}</code></span>` : ''}
                ${ch.language ? `<span>语言: ${esc(ch.language)}</span>` : ''}
                ${ch.last_synced_at ? `<span>往期同步 ${esc(new Date(ch.last_synced_at).toLocaleString())}</span>` : ''}
              </div>
              ${episodes.length
                ? episodes.map(ep => {
                  const metaParts = [];
                  if (ep.published_at) metaParts.push(String(ep.published_at).slice(0, 10));
                  if (ep.status) metaParts.push(ep.status);
                  if (ep.views != null) metaParts.push(`${ep.views} 播放`);
                  if (ep.likes != null) metaParts.push(`${ep.likes} 赞`);
                  if (ep.comments != null) metaParts.push(`${ep.comments} 评`);
                  if (ep.youtube_video_id) metaParts.push(ep.youtube_video_id);
                  const tags = Array.isArray(ep.tags) ? ep.tags : [];
                  return `
                    <div class="channel-episode-item is-detailed">
                      <div class="channel-episode-main">
                        <b>${esc(ep.title || ep.youtube_video_id || '(无标题)')}</b>
                        ${ep.summary || ep.description ? `<div class="channel-episode-desc">${esc(String(ep.summary || ep.description).slice(0, 140))}</div>` : ''}
                        ${tags.length ? `<div class="channel-episode-tags">${tags.slice(0, 6).map(t => `<span class="status-badge">${esc(t)}</span>`).join('')}</div>` : ''}
                      </div>
                      <span class="channel-episode-meta">${esc(metaParts.join(' · '))}</span>
                      ${ch.authorized && ep.youtube_video_id ? `<button type="button" class="compact-action" data-action="video-comments" data-id="${esc(id)}" data-video-id="${esc(ep.youtube_video_id)}">评论</button>` : ''}
                    </div>
                  `;
                }).join('')
                : '<span class="settings-note">暂无往期记录，可点击「同步往期」拉取。</span>'}
              ${episodePage.hasMore ? `<button type="button" class="compact-action" data-action="more-episodes" data-id="${esc(id)}">加载更早视频</button>` : ''}
            </div>
          ` : ''}
        </div>
      `;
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
      expandedProxies.add(channelId);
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

    if (action === 'voice-toggle') {
      if (expandedVoices.has(id)) expandedVoices.delete(id);
      else expandedVoices.add(id);
      render();
      return;
    }

    if (action === 'voice-save') {
      const card = btn.closest('.channel-card');
      const provider = card?.querySelector(`select[data-voice-provider="${CSS.escape(id)}"]`)?.value || 'fish-audio';
      const referenceId = card?.querySelector(`input[data-voice-ref="${CSS.escape(id)}"]`)?.value?.trim() || '';
      const model = card?.querySelector(`select[data-voice-model="${CSS.escape(id)}"]`)?.value || (provider === 'elevenlabs' ? 'eleven_multilingual_v2' : 's1');
      if (!referenceId) { toast(provider === 'elevenlabs' ? '请填写 ElevenLabs 音色 ID' : '请填写 Fish Audio 音色 ID'); return; }
      btn.disabled = true;
      try {
        await api(`/api/channels/${encodeURIComponent(id)}/voice`, 'PUT', { provider, referenceId, voiceId: referenceId, model });
        toast('频道音色已保存');
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'voice-clear') {
      btn.disabled = true;
      try {
        await api(`/api/channels/${encodeURIComponent(id)}/voice`, 'PUT', { clear: true });
        toast('频道音色已清除');
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'voice-preview') {
      const card = btn.closest('.channel-card');
      const provider = card?.querySelector(`select[data-voice-provider="${CSS.escape(id)}"]`)?.value || 'fish-audio';
      const referenceId = card?.querySelector(`input[data-voice-ref="${CSS.escape(id)}"]`)?.value?.trim() || '';
      const model = card?.querySelector(`select[data-voice-model="${CSS.escape(id)}"]`)?.value || (provider === 'elevenlabs' ? 'eleven_multilingual_v2' : 's1');
      const prevText = btn.textContent;
      btn.disabled = true;
      btn.textContent = '生成中…';
      stopPreview();
      const request = previewRequest = new AbortController();
      try {
        const endpoint = provider === 'elevenlabs' ? '/api/elevenlabs/preview' : '/api/fish-audio/preview';
        const resp = await fetch(endpoint, {
          signal: request.signal,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ referenceId, voiceId: referenceId, model, modelId: model }),
        });
        if (!resp.ok) {
          let errMsg = `试听失败（HTTP ${resp.status}）`;
          try { const j = await resp.json(); if (j?.error) errMsg = j.error; } catch {}
          throw new Error(errMsg);
        }
        const blob = await resp.blob();
        if (request.signal.aborted) return;
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        activePreviewAudio = audio;
        audio.onended = audio.onerror = () => {
          if (activePreviewAudio === audio) stopPreview();
        };
        await audio.play();
      } catch (error) {
        if (request.signal.aborted) return;
        stopPreview();
        toast(error);
      } finally {
        btn.disabled = false;
        btn.textContent = prevText;
      }
      return;
    }

    if (action === 'proxy-toggle') {
      if (expandedProxies.has(id)) expandedProxies.delete(id);
      else expandedProxies.add(id);
      render();
      return;
    }

    if (action === 'proxy-import-file') {
      const card = btn.closest('.channel-card');
      card?.querySelector(`input[data-proxy-file="${CSS.escape(id)}"]`)?.click();
      return;
    }

    if (action === 'proxy-save') {
      const card = btn.closest('.channel-card');
      const rawInput = card?.querySelector(`textarea[data-proxy-uri="${CSS.escape(id)}"]`)?.value?.trim() || '';
      const enabled = Boolean(card?.querySelector(`input[data-proxy-enabled="${CSS.escape(id)}"]`)?.checked);
      const prevText = btn.textContent;
      btn.disabled = true;
      btn.textContent = '校验中…';
      try {
        const payload = { enabled };
        if (rawInput) {
          payload.uri = JSON.stringify(parseChannelProxy(rawInput));
        }
        await api(`/api/channels/${encodeURIComponent(id)}/proxy`, 'PUT', payload);
        toast(rawInput ? '频道代理已通过 sing-box 校验并保存' : '频道代理状态已更新');
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
        btn.textContent = prevText;
      }
      return;
    }

    if (action === 'proxy-clear') {
      if (!await confirmAction({ title: '清除频道代理', confirmLabel: '清除并改为直连',
        body: '<p>清除后，该频道的 YouTube 请求会改为直连。只想暂时停用时，请关闭「启用」并保存。</p>' })) return;
      btn.disabled = true;
      try {
        await api(`/api/channels/${encodeURIComponent(id)}/proxy`, 'PUT', { clear: true });
        toast('频道代理已清除');
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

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
        toast(cleanupSummary(result));
        await refreshStatus();
        if (activeTab === 'assets') await assets.refresh();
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
        playlistPanel.close(id);
        expandedProxies.delete(id);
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
      switchTab('assets');
      return;
    }
  });

  function applyChannelProxyJson(box, content) {
    const id = box?.dataset?.proxyDrop;
    if (!id) return;
    const nodes = extractChannelProxyNodes(content);
    const select = box.querySelector(`select[data-proxy-nodes="${CSS.escape(id)}"]`);
    const textarea = box.querySelector(`textarea[data-proxy-uri="${CSS.escape(id)}"]`);
    if (select) {
      select.innerHTML = nodes.map((n, i) => `<option value="${esc(n.value)}"${i === 0 ? ' selected' : ''}>${esc(n.name)}</option>`).join('');
      select.classList.toggle('hidden', nodes.length < 2);
    }
    if (textarea) textarea.value = nodes[0].value;
    toast(`已自动选中：${nodes[0].name}`);
  }

  listEl?.addEventListener('dragover', (e) => {
    const box = e.target.closest?.('[data-proxy-drop]');
    if (!box) return;
    e.preventDefault();
    box.classList.add('is-dragging');
  });
  listEl?.addEventListener('dragleave', (e) => {
    const box = e.target.closest?.('[data-proxy-drop]');
    if (!box || box.contains(e.relatedTarget)) return;
    box.classList.remove('is-dragging');
  });
  listEl?.addEventListener('drop', async (e) => {
    const box = e.target.closest?.('[data-proxy-drop]');
    if (!box) return;
    e.preventDefault();
    box.classList.remove('is-dragging');
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    try {
      if (file.size > 900000) throw new Error('JSON 文件过大');
      applyChannelProxyJson(box, await file.text());
    } catch (error) {
      toast(error);
    }
  });
  listEl?.addEventListener('paste', (e) => {
    const textarea = e.target.closest?.('textarea[data-proxy-uri]');
    if (!textarea) return;
    const content = e.clipboardData?.getData('text')?.trim() || '';
    if (content.startsWith('{') || content.startsWith('[')) {
      e.preventDefault();
      try {
        applyChannelProxyJson(textarea.closest('[data-proxy-drop]'), content);
      } catch (error) {
        toast(error);
      }
    }
  });
  listEl?.addEventListener('change', async (e) => {
    const fileInput = e.target.closest?.('input[data-proxy-file]');
    if (fileInput) {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (!file) return;
      try {
        if (file.size > 900000) throw new Error('JSON 文件过大');
        applyChannelProxyJson(fileInput.closest('[data-proxy-drop]'), await file.text());
      } catch (error) {
        toast(error);
      }
      return;
    }
    const voiceProviderSelect = e.target.closest?.('select[data-voice-provider]');
    if (voiceProviderSelect) {
      const id = voiceProviderSelect.dataset.voiceProvider;
      const card = voiceProviderSelect.closest('.channel-card');
      const isEl = voiceProviderSelect.value === 'elevenlabs';
      const refInput = id ? card?.querySelector(`input[data-voice-ref="${CSS.escape(id)}"]`) : null;
      const modelSelect = id ? card?.querySelector(`select[data-voice-model="${CSS.escape(id)}"]`) : null;
      if (refInput) refInput.placeholder = isEl ? 'ElevenLabs 音色 ID（voice_id）' : 'Fish Audio 音色 ID（reference_id）';
      if (modelSelect) {
        const models = isEl ? ['eleven_multilingual_v2', 'eleven_flash_v2_5', 'eleven_turbo_v2_5'] : ['s1', 'speech-1.6'];
        modelSelect.innerHTML = models.map(m => `<option value="${m}">${m}</option>`).join('');
      }
      return;
    }
    const nodeSelect = e.target.closest?.('select[data-proxy-nodes]');
    if (nodeSelect) {
      const box = nodeSelect.closest('[data-proxy-drop]');
      const id = box?.dataset?.proxyDrop;
      const textarea = id ? box.querySelector(`textarea[data-proxy-uri="${CSS.escape(id)}"]`) : null;
      if (textarea) textarea.value = nodeSelect.value;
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
    if (comments.close() || bundleUi.dismissTopSubDialog()) return;
    if (!assets.closeDialog()) closeModal();
  });
}
