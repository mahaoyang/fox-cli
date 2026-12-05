import { api } from './api.js';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const PLATFORM_LABELS = {
  youtube: 'YouTube',
  bilibili: 'Bilibili',
  tiktok: 'TikTok',
  xiaohongshu: '小红书',
  x: 'X (Twitter)',
  other: '其他',
};

const KIND_LABELS = {
  api_key: 'API Key',
  oauth_json: 'OAuth JSON',
  cookie: 'Cookie',
  other: '其他凭据',
};

export function setupChannels({ $, toast }) {
  const modal = $('#channels-modal');
  const openBtn = $('#channels-open');
  const closeBtn = $('#channels-close');
  if (!modal || !openBtn) return;

  const statusNote = $('#channels-status-note');
  const keysCountEl = $('#channels-keys-count');
  const credsBadges = $('#channels-creds-badges');
  const gotoKeysBtn = $('#channels-goto-keys');
  const panelChannels = $('#channels-panel-channels');
  const panelKeys = $('#channels-panel-keys');
  const tabBtns = Array.from(modal.querySelectorAll('.channel-platform-tab[data-tab]'));

  // Connect channel controls
  const connectBtn = $('#channel-connect-btn');
  const connectBox = $('#channel-connect-box');
  const listEl = $('#channels-list');

  // Platform keys inputs
  const dropzone = $('#channel-key-dropzone');
  const keyPlatformSelect = $('#channel-key-platform');
  const keyKindSelect = $('#channel-key-kind');
  const keyNameInput = $('#channel-key-name');
  const keyValueInput = $('#channel-key-value');
  const keyFileInput = $('#channel-key-file');
  const keyActiveCheckbox = $('#channel-key-active');
  const keySaveBtn = $('#channel-key-save');
  const keysListEl = $('#channel-keys-list');

  let currentStatus = null;
  let activeTab = 'channels';
  let pendingFileName = '';
  const pollTimers = new Map();
  const expandedEpisodes = new Map(); // channelId -> episodes[]
  const expandedProxies = new Set();  // channelId

  const switchTab = (tab) => {
    activeTab = tab;
    tabBtns.forEach(btn => {
      const isCurrent = btn.dataset.tab === tab;
      btn.classList.toggle('active', isCurrent);
      btn.setAttribute('aria-selected', isCurrent ? 'true' : 'false');
    });
    panelChannels.classList.toggle('hidden', tab !== 'channels');
    panelKeys.classList.toggle('hidden', tab !== 'keys');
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

  const closeModal = () => {
    modal.classList.add('hidden');
    clearAllPolls();
  };

  async function refreshStatus() {
    statusNote.textContent = '正在加载频道桥接状态…';
    try {
      currentStatus = await api('/api/channels/status');
      render();
    } catch (error) {
      statusNote.textContent = `加载失败：${error.message || error}`;
    }
  }

  function startAuthPoll(channelId) {
    clearPoll(channelId);
    const timer = setInterval(async () => {
      if (modal.classList.contains('hidden')) {
        clearPoll(channelId);
        return;
      }
      try {
        const res = await api(`/api/channels/${encodeURIComponent(channelId)}/auth`);
        if (res.authorized || res.authJob?.status === 'done') {
          clearPoll(channelId);
          toast(`频道 ${channelId} 授权成功`);
          await refreshStatus();
        } else if (res.authJob?.status === 'error' || res.authJob?.status === 'cancelled') {
          clearPoll(channelId);
          await refreshStatus();
        }
      } catch {
        // ignore transient poll errors
      }
    }, 2000);
    pollTimers.set(channelId, timer);
  }

  function detectAndFillKey(text, fileName = '') {
    const trimmed = String(text || '').trim();
    if (!trimmed) return;
    keyValueInput.value = trimmed;
    pendingFileName = fileName || '';
    if (fileName && !keyNameInput.value.trim()) {
      keyNameInput.value = fileName.replace(/\.(json|txt|key)$/i, '');
    }
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed);
        keyKindSelect.value = 'oauth_json';
        if (parsed.platform && PLATFORM_LABELS[String(parsed.platform).toLowerCase()]) {
          keyPlatformSelect.value = String(parsed.platform).toLowerCase();
        } else if (parsed.installed || parsed.web || parsed.oauth_client) {
          keyPlatformSelect.value = 'youtube';
        }
        if (!keyNameInput.value.trim()) {
          if (parsed.schema_version) {
            keyNameInput.value = `${keyPlatformSelect.value} 规范凭据`;
          } else if (parsed.installed || parsed.web || parsed.oauth_client) {
            keyNameInput.value = 'YouTube OAuth Client';
          }
        }
        return;
      } catch {}
    }
    if (/^AIza[0-9A-Za-z_-]{20,}$/.test(trimmed)) {
      keyPlatformSelect.value = 'youtube';
      keyKindSelect.value = 'api_key';
      if (!keyNameInput.value.trim()) keyNameInput.value = 'YouTube Data API Key';
    }
  }

  async function handleImportedFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      detectAndFillKey(text, file.name);
      toast(`已载入文件 ${file.name}，点击“保存 Key”生效`);
    } catch (err) {
      toast(err);
    }
  }

  keyFileInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    await handleImportedFile(file);
    keyFileInput.value = '';
  });

  keyValueInput?.addEventListener('paste', () => {
    setTimeout(() => detectAndFillKey(keyValueInput.value), 0);
  });

  if (dropzone) {
    const stop = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };
    ['dragenter', 'dragover'].forEach(ev => {
      dropzone.addEventListener(ev, (e) => {
        stop(e);
        dropzone.classList.add('is-dragover');
      });
    });
    ['dragleave', 'drop'].forEach(ev => {
      dropzone.addEventListener(ev, (e) => {
        stop(e);
        dropzone.classList.remove('is-dragover');
      });
    });
    dropzone.addEventListener('drop', async (e) => {
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        await handleImportedFile(file);
        return;
      }
      const text = e.dataTransfer?.getData('text/plain');
      if (text) detectAndFillKey(text);
    });
  }

  keySaveBtn?.addEventListener('click', async () => {
    const value = keyValueInput.value.trim();
    if (!value) {
      toast('请先粘贴 Key / JSON 内容或拖入配置文件');
      return;
    }
    keySaveBtn.disabled = true;
    try {
      await api('/api/channels/keys', 'POST', {
        platform: keyPlatformSelect.value,
        kind: keyKindSelect.value,
        name: keyNameInput.value.trim(),
        fileName: pendingFileName,
        value,
        active: keyActiveCheckbox.checked,
      });
      keyNameInput.value = '';
      keyValueInput.value = '';
      pendingFileName = '';
      toast('平台 Key 已保存');
      await refreshStatus();
    } catch (error) {
      toast(error);
    } finally {
      keySaveBtn.disabled = false;
    }
  });

  function renderKeys(platformKeys = []) {
    keysCountEl.textContent = String(platformKeys.length);
    if (!platformKeys.length) {
      keysListEl.innerHTML = '<p class="settings-note">还没有保存的平台 Key。请在上方粘贴或拖入 .json / .txt 配置文件添加。</p>';
      return;
    }
    keysListEl.innerHTML = platformKeys.map(k => {
      const platLabel = PLATFORM_LABELS[k.platform] || k.platform;
      const kindLabel = KIND_LABELS[k.kind] || k.kind;
      return `
        <div class="channel-card" data-key-id="${escapeHtml(k.id)}">
          <div class="channel-card-head">
            <div class="channel-card-info">
              <div class="channel-card-title">
                <b>${escapeHtml(k.name)}</b>
                <span class="channel-badge">${escapeHtml(platLabel)}</span>
                <span class="channel-badge">${escapeHtml(kindLabel)}</span>
                ${k.active ? '<span class="channel-badge ok">当前启用</span>' : ''}
              </div>
              <div class="channel-card-meta platform-key-preview">
                ${escapeHtml(k.preview || '已配置')}
                ${k.fileName ? ` · 文件: ${escapeHtml(k.fileName)}` : ''}
              </div>
            </div>
            <div class="channel-card-actions">
              ${!k.active ? `<button class="channel-btn" data-key-action="activate" data-id="${escapeHtml(k.id)}">启用</button>` : ''}
              <button class="channel-btn" data-key-action="copy" data-id="${escapeHtml(k.id)}">复制</button>
              <button class="channel-btn danger" data-key-action="delete" data-id="${escapeHtml(k.id)}">删除</button>
            </div>
          </div>
        </div>
      `;
    }).join('');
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
      `<span class="channel-badge ${credentials?.youtubeApiKeyConfigured ? 'ok' : 'warn'}">YouTube API Key ${credentials?.youtubeApiKeyConfigured ? '已启用' : '未配置'}</span>`,
      `<span class="channel-badge ${credentials?.youtubeClientSecretConfigured ? 'ok' : 'warn'}">OAuth Secret ${credentials?.youtubeClientSecretConfigured ? '已启用' : '未配置'}</span>`,
    ].join(' ');

    renderKeys(credentials?.platformKeys || []);

    if (!channels || !channels.length) {
      listEl.innerHTML = '<p class="settings-note">还没有关联的频道。点击上方「+ 授权连接 YouTube 频道」，在浏览器完成授权后将自动拉取频道信息。</p>';
      return;
    }

    listEl.innerHTML = channels.map(ch => {
      const id = ch.channel_id || ch.id || '';
      const authJob = ch.authJob;
      const isPending = authJob?.status === 'pending';
      const episodes = expandedEpisodes.get(id);
      const proxyOpen = expandedProxies.has(id);
      const proxy = ch.proxy;
      if (isPending && !pollTimers.has(id)) startAuthPoll(id);

      return `
        <div class="channel-card" data-channel-id="${escapeHtml(id)}">
          <div class="channel-card-head">
            <div class="channel-card-info">
              <div class="channel-card-title">
                <b>${escapeHtml(ch.name || id)}</b>
                <span class="channel-badge">${escapeHtml(PLATFORM_LABELS[ch.platform] || ch.platform || 'YouTube')}</span>
                <span class="channel-badge ${ch.authorized ? 'ok' : 'warn'}">${ch.authorized ? '已授权' : '未授权'}</span>
                ${proxy?.uri ? `<span class="channel-badge ${proxy.enabled ? 'ok' : ''}">代理${proxy.enabled ? '已开' : '已停'}</span>` : ''}
              </div>
              <div class="channel-card-meta" title="${escapeHtml(id)}">
                <code>${escapeHtml(id)}</code>${ch.youtube_channel_id && ch.youtube_channel_id !== id ? ` · <code>${escapeHtml(ch.youtube_channel_id)}</code>` : ''}${ch.language ? ` · ${escapeHtml(ch.language)}` : ''}
              </div>
            </div>
            <div class="channel-card-actions">
              <button class="channel-btn" data-action="sync" data-id="${escapeHtml(id)}" title="同步往期视频">同步</button>
              <button class="channel-btn" data-action="episodes" data-id="${escapeHtml(id)}" title="查看已同步的往期视频记忆">${episodes ? '收起' : '记忆'}</button>
              <button class="channel-btn" data-action="proxy-toggle" data-id="${escapeHtml(id)}" title="配置频道代理">代理</button>
              <button class="channel-btn" data-action="auth" data-id="${escapeHtml(id)}" title="${ch.authorized ? '重新进行 OAuth 授权' : '进行 OAuth 授权登录'}">${ch.authorized ? '重授' : '授权'}</button>
              <button class="channel-btn danger" data-action="delete" data-id="${escapeHtml(id)}" title="删除此频道">删除</button>
            </div>
          </div>
          ${proxyOpen ? `
            <div class="channel-proxy-box">
              <div class="channel-proxy-row">
                <input type="text" data-proxy-uri="${escapeHtml(id)}" value="${escapeHtml(proxy?.uri || '')}" placeholder="例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080" />
                <label class="checkbox-label channel-switch-label"><input type="checkbox" role="switch" data-proxy-enabled="${escapeHtml(id)}" ${proxy?.enabled !== false ? 'checked' : ''} /> 启用</label>
                <button class="primary-button small" data-action="proxy-save" data-id="${escapeHtml(id)}">保存代理</button>
                ${proxy?.uri ? `<button class="outline-button small" data-action="proxy-clear" data-id="${escapeHtml(id)}">清除</button>` : ''}
              </div>
            </div>
          ` : ''}
          ${isPending ? `
            <div class="channel-auth-box">
              <div><b>等待浏览器完成 Google OAuth 授权…</b></div>
              ${authJob.authUrl ? `<a class="channel-auth-url" href="${escapeHtml(authJob.authUrl)}" target="_blank" rel="noreferrer">${escapeHtml(authJob.authUrl)}</a>` : '<span class="settings-note">正在生成授权链接…</span>'}
              <div class="channel-actions-row" style="margin-top:0">
                ${authJob.authUrl ? `<button class="secondary-button small" data-action="copy-auth" data-url="${escapeHtml(authJob.authUrl)}">复制授权链接</button>` : ''}
                <button class="outline-button small" data-action="cancel-auth" data-id="${escapeHtml(id)}">取消授权</button>
              </div>
            </div>
          ` : ''}
          ${authJob?.status === 'error' && authJob.error ? `<div class="form-error">${escapeHtml(authJob.error)}</div>` : ''}
          ${episodes ? `
            <div class="channel-episodes">
              ${episodes.length
                ? episodes.map(ep => `<div class="channel-episode-item"><span>${escapeHtml(ep.title || ep.youtube_video_id || '(无标题)')}</span><span>${escapeHtml((ep.published_at || '').slice(0, 10))}</span></div>`).join('')
                : '<span class="settings-note">暂无已同步的往期视频记录，请点击“同步往期视频”。</span>'}
            </div>
          ` : ''}
        </div>
      `;
    }).join('');
  }

  keysListEl?.addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-key-action]');
    if (!btn) return;
    const action = btn.dataset.keyAction;
    const id = btn.dataset.id;

    if (action === 'activate') {
      btn.disabled = true;
      try {
        await api(`/api/channels/keys/${encodeURIComponent(id)}/activate`, 'POST');
        toast('已切换当前启用的平台 Key');
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'copy') {
      btn.disabled = true;
      try {
        const res = await api(`/api/channels/keys/${encodeURIComponent(id)}/reveal`);
        await navigator.clipboard.writeText(res.value || '');
        toast('已复制到剪贴板');
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'delete') {
      btn.disabled = true;
      try {
        await api(`/api/channels/keys/${encodeURIComponent(id)}`, 'DELETE');
        toast('平台 Key 已删除');
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
    }
  });

  const renderConnectBox = (job) => {
    if (!connectBox) return;
    if (!job || job.status !== 'pending') {
      connectBox.classList.add('hidden');
      connectBox.innerHTML = '';
      return;
    }
    connectBox.classList.remove('hidden');
    connectBox.innerHTML = `
      <div><strong>等待浏览器完成 Google OAuth 授权…</strong>（授权后将自动获取频道名称与 ID）</div>
      ${job.authUrl ? `<a href="${escapeHtml(job.authUrl)}" target="_blank" rel="noopener">${escapeHtml(job.authUrl)}</a>` : '<span class="settings-note">正在生成授权链接…</span>'}
      <div class="channel-actions-row" style="margin-top:4px">
        ${job.authUrl ? `<button class="secondary-button small" type="button" data-connect-action="copy" data-url="${escapeHtml(job.authUrl)}">复制链接</button>` : ''}
        <button class="text-button" type="button" data-connect-action="cancel">取消授权</button>
      </div>
    `;
  };

  const mergeConnectedChannel = (ch) => {
    const id = ch?.channel_id || ch?.id;
    if (!id || !currentStatus) return;
    const list = Array.isArray(currentStatus.channels) ? [...currentStatus.channels] : [];
    const entry = { ...ch, id, channel_id: id, platform: ch.platform || 'youtube', authorized: true };
    const idx = list.findIndex(item => (item.channel_id || item.id) === id);
    if (idx >= 0) list[idx] = { ...list[idx], ...entry };
    else list.unshift(entry);
    currentStatus = { ...currentStatus, channels: list };
    render();
  };

  let connectFocusHandler = null;
  const stopConnectPoll = () => {
    clearPoll('__connect__');
    if (connectFocusHandler) {
      window.removeEventListener('focus', connectFocusHandler);
      document.removeEventListener('visibilitychange', connectFocusHandler);
      connectFocusHandler = null;
    }
  };

  const pollConnect = () => {
    stopConnectPoll();
    let checking = false;
    const check = async () => {
      if (checking) return;
      checking = true;
      try {
        const res = await api('/api/channels/connect');
        const job = res.connectJob;
        if (!job || job.status === 'done') {
          stopConnectPoll();
          renderConnectBox(null);
          if (connectBtn) connectBtn.disabled = false;
          const name = res.channel?.name || res.channel?.channel_id || 'YouTube 频道';
          toast(`已授权连接频道：${name}`);
          mergeConnectedChannel(res.channel);
          refreshStatus();
          return;
        }
        if (job.status === 'error' || job.status === 'cancelled') {
          stopConnectPoll();
          renderConnectBox(null);
          if (connectBtn) connectBtn.disabled = false;
          if (job.error) toast(job.error);
          return;
        }
        renderConnectBox(job);
      } catch {
        stopConnectPoll();
        renderConnectBox(null);
        if (connectBtn) connectBtn.disabled = false;
      } finally {
        checking = false;
      }
    };
    connectFocusHandler = () => {
      if (document.visibilityState !== 'hidden') check();
    };
    window.addEventListener('focus', connectFocusHandler);
    document.addEventListener('visibilitychange', connectFocusHandler);
    const timer = setInterval(check, 600);
    pollTimers.set('__connect__', timer);
  };

  connectBtn?.addEventListener('click', async () => {
    connectBtn.disabled = true;
    try {
      const res = await api('/api/channels/connect', 'POST');
      if (res.authUrl) {
        window.open(res.authUrl, '_blank', 'noopener');
      }
      if (res.status === 'done') {
        renderConnectBox(null);
        connectBtn.disabled = false;
        const name = res.channel?.name || res.channel?.channel_id || 'YouTube 频道';
        toast(`已授权连接频道：${name}`);
        await refreshStatus();
        return;
      }
      renderConnectBox(res);
      pollConnect();
    } catch (error) {
      connectBtn.disabled = false;
      renderConnectBox(null);
      toast(error);
    }
  });

  connectBox?.addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-connect-action]');
    if (!btn) return;
    const action = btn.dataset.connectAction;
    if (action === 'copy') {
      try {
        await navigator.clipboard.writeText(btn.dataset.url || '');
        toast('授权链接已复制');
      } catch {
        toast('复制失败，请手动点击链接');
      }
      return;
    }
    if (action === 'cancel') {
      stopConnectPoll();
      try {
        await api('/api/channels/connect', 'DELETE');
      } catch {}
      renderConnectBox(null);
      if (connectBtn) connectBtn.disabled = false;
      toast('已取消授权');
    }
  });

  listEl?.addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const id = btn.dataset.id;

    if (action === 'copy-auth') {
      try {
        await navigator.clipboard.writeText(btn.dataset.url || '');
        toast('授权链接已复制');
      } catch {
        toast('复制失败，请手动点击链接');
      }
      return;
    }

    if (action === 'proxy-toggle') {
      if (expandedProxies.has(id)) expandedProxies.delete(id);
      else expandedProxies.add(id);
      render();
      return;
    }

    if (action === 'proxy-save') {
      const card = btn.closest('.channel-card');
      const uri = card?.querySelector(`input[data-proxy-uri="${CSS.escape(id)}"]`)?.value?.trim() || '';
      const enabled = Boolean(card?.querySelector(`input[data-proxy-enabled="${CSS.escape(id)}"]`)?.checked);
      btn.disabled = true;
      try {
        await api(`/api/channels/${encodeURIComponent(id)}/proxy`, 'PUT', { uri, enabled });
        toast(uri ? '频道代理已保存' : '频道代理已清除');
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'proxy-clear') {
      btn.disabled = true;
      try {
        await api(`/api/channels/${encodeURIComponent(id)}/proxy`, 'PUT', { uri: '', enabled: false });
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
        const res = await api(`/api/channels/${encodeURIComponent(id)}/auth`, 'POST');
        if (res.authUrl) {
          window.open(res.authUrl, '_blank', 'noopener,noreferrer');
          toast('已生成授权链接，请在浏览器中完成登录');
        }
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
        const count = res?.synced ?? res?.count ?? res?.fetched ?? '';
        toast(count !== '' ? `同步完成，共获取 ${count} 条视频记忆` : '频道往期视频同步完成');
        if (expandedEpisodes.has(id)) {
          const eps = await api(`/api/channels/${encodeURIComponent(id)}/episodes?limit=30`);
          expandedEpisodes.set(id, Array.isArray(eps) ? eps : []);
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

    if (action === 'delete') {
      if (!confirm('确定要删除该频道及其本地授权凭证和记忆记录吗？')) return;
      btn.disabled = true;
      try {
        await api(`/api/channels/${encodeURIComponent(id)}`, 'DELETE');
        expandedEpisodes.delete(id);
        expandedProxies.delete(id);
        toast('频道已删除');
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'episodes') {
      if (expandedEpisodes.has(id)) {
        expandedEpisodes.delete(id);
        render();
        return;
      }
      btn.disabled = true;
      try {
        const eps = await api(`/api/channels/${encodeURIComponent(id)}/episodes?limit=30`);
        expandedEpisodes.set(id, Array.isArray(eps) ? eps : []);
        render();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
    }
  });

  openBtn.addEventListener('click', () => {
    modal.classList.remove('hidden');
    refreshStatus();
  });
  closeBtn.onclick = closeModal;
  modal.querySelector('.modal-backdrop').onclick = closeModal;
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !modal.classList.contains('hidden')) closeModal();
  });
}
