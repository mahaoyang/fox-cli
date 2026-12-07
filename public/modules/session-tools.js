import { api } from './api.js';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const FRIENDLY_TOOL_NAMES = {
  'video-studio': '视频制作',
  'assets-downloader': '素材下载',
  'demo-recorder': '录屏演示',
  'media-postprocess': '媒体后处理',
  'compshare-cli': '优云智算',
  'xiangongyun': '仙宫云',
  'local-env': '本机环境',
};

function displayToolName(tool) {
  const raw = String(tool?.name || '').trim();
  const key = raw.toLowerCase();
  return FRIENDLY_TOOL_NAMES[key] || raw || '未命名工具';
}

export function createSessionTools({ $, toast, selected }) {
  const openBtn = $('#session-tools-btn');
  const countEl = $('#session-tools-count');
  const channelControls = $('.session-channel-controls');
  const channelBtn = $('#session-channel-btn');
  const playlistBtn = $('#session-playlist-btn');
  const channelMenu = $('#session-channel-menu');
  let activeMenuKind = ''; // '' | 'channel' | 'playlist'
  let channelsLoaded = false;
  let channelsUnavailable = false;
  const modal = $('#session-tools-modal');
  const closeBtn = $('#session-tools-close');
  const manageBtn = $('#session-tools-manage');
  const listEl = $('#session-tools-list');
  const globalSection = $('#global-tools-section');
  const globalListEl = $('#global-tools-list');
  const pathInput = $('#global-tool-path');
  const nameInput = $('#global-tool-name');
  const addBtn = $('#global-tool-add');
  const runtimeOpenBtn = $('#runtime-open');

  let catalog = [];
  let channelBridgeInfo = null;
  let channelsCatalog = [];
  const playlistsCache = new Map(); // channelId -> playlists[]
  let loaded = false;
  const selectedBySession = new Map(); // key -> Set<toolId>
  const channelCtxBySession = new Map(); // key -> { channelId, channelName, playlistId, playlistTitle }

  const currentKey = () => {
    const item = selected?.();
    if (!item?.id) return '';
    return `${item.id}:${item.sessionId || '__new__'}`;
  };

  function currentTarget() {
    const item = selected?.();
    if (!item?.id) return null;
    if (item.sessionId) {
      const conv = (item.conversations || []).find(c => c.sessionId === item.sessionId);
      return { item, sessionId: item.sessionId, target: conv || null, key: `${item.id}:${item.sessionId}` };
    }
    return { item, sessionId: '@new', target: item, key: `${item.id}:__new__` };
  }

  function getDefaultToolIds() {
    return catalog.filter(t => t.defaultEnabled && t.exists !== false).map(t => t.id);
  }

  function hydrateCurrentSession() {
    const cur = currentTarget();
    if (!cur) return;
    const mounts = cur.target?.workState?.mounts;
    if (mounts && typeof mounts === 'object') {
      selectedBySession.set(cur.key, new Set(Array.isArray(mounts.selectedTools) ? mounts.selectedTools : []));
      if (mounts.channel?.channelId) {
        channelCtxBySession.set(cur.key, {
          channelId: mounts.channel.channelId,
          channelName: mounts.channel.channelName || mounts.channel.channelId,
          playlistId: mounts.channel.playlistId || '',
          playlistTitle: mounts.channel.playlistTitle || '',
        });
      } else {
        channelCtxBySession.delete(cur.key);
      }
    } else if (cur.target) {
      if (cur.sessionId === '@new') {
        const defaults = getDefaultToolIds();
        if (defaults.length) selectedBySession.set(cur.key, new Set(defaults));
        else selectedBySession.delete(cur.key);
      } else {
        selectedBySession.delete(cur.key);
      }
      channelCtxBySession.delete(cur.key);
    }
  }

  async function persistCurrentMounts() {
    const cur = currentTarget();
    if (!cur) return;
    const selectedTools = [...(selectedBySession.get(cur.key) || [])];
    const ch = channelCtxBySession.get(cur.key);
    const channel = ch?.channelId ? {
      channelId: ch.channelId,
      channelName: ch.channelName || ch.channelId,
      playlistId: ch.playlistId || '',
      playlistTitle: ch.playlistTitle || '',
    } : null;
    const mountsPayload = { selectedTools, channel };
    if (cur.target) {
      cur.target.workState = {
        ...(cur.target.workState || {}),
        mounts: {
          ...(cur.target.workState?.mounts || {}),
          ...mountsPayload,
        },
      };
    }
    try {
      const res = await api(`/api/instances/${encodeURIComponent(cur.item.id)}/work-state`, 'PATCH', {
        sessionId: cur.sessionId,
        value: { mounts: mountsPayload },
      });
      if (res?.workState && cur.target) cur.target.workState = res.workState;
    } catch (err) {
      toast(err);
    }
  }

  const getSelectedSet = (key = currentKey(), create = false) => {
    if (!key) return null;
    let set = selectedBySession.get(key);
    if (!set && create) {
      set = new Set();
      selectedBySession.set(key, set);
    }
    return set || null;
  };

  async function loadCatalog(force = false) {
    if (loaded && !force) return catalog;
    try {
      const res = await api('/api/tools');
      catalog = Array.isArray(res?.tools) ? res.tools : [];
      if (res?.channelBridge) channelBridgeInfo = res.channelBridge;
      loaded = true;
    } catch (err) {
      if (force) toast(err);
    }
    hydrateCurrentSession();
    renderButton();
    renderModalList();
    renderGlobalList();
    return catalog;
  }

  async function loadChannelsCatalog(force = false) {
    if (!channelBtn) return;
    if (channelsLoaded && !force) return;
    try {
      const res = await api('/api/channels/status');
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

  function formatToolsTooltip(activeTools) {
    if (!activeTools.length) {
      return ['会话工具 · 未启用', '点击选择要挂载的本地工具'].join('\n');
    }
    return [
      `已启用工具（${activeTools.length}）`,
      ...activeTools.map(t => `· ${displayToolName(t)}`),
      '点击管理当前会话工具',
    ].join('\n');
  }

  function renderButton() {
    const key = currentKey();
    const set = getSelectedSet(key);
    const availableTools = catalog.filter(t => t.exists !== false);
    const activeTools = set ? availableTools.filter(t => set.has(t.id)) : [];

    if (openBtn) {
      openBtn.classList.toggle('hidden', availableTools.length === 0);
      openBtn.classList.toggle('is-active', activeTools.length > 0);
      openBtn.title = formatToolsTooltip(activeTools);
    }
    if (countEl) {
      countEl.textContent = activeTools.length ? String(activeTools.length) : '';
      countEl.classList.toggle('hidden', !activeTools.length);
    }
  }

  function renderModalList() {
    if (!listEl) return;
    const available = catalog.filter(t => t.exists !== false);
    if (!available.length) {
      listEl.innerHTML = '<p class="settings-note">当前环境未检测到可用本地工具。可点击右上角「全局管理」或在设置 → 本地工具库中添加。</p>';
      return;
    }
    const key = currentKey();
    const set = getSelectedSet(key);
    listEl.innerHTML = available.map(t => {
      const checked = Boolean(set?.has(t.id));
      const label = displayToolName(t);
      return `
        <div class="session-tool-row" data-tool-id="${escapeHtml(t.id)}" title="${escapeHtml(t.path)}">
          <div class="session-tool-info">
            <div class="session-tool-title">
              <b>${escapeHtml(label)}</b>
            </div>
          </div>
          <div class="session-tool-controls">
            <label class="checkbox-label channel-switch-label" title="挂载到当前会话">
              <input type="checkbox" role="switch" data-toggle-tool="${escapeHtml(t.id)}" ${checked ? 'checked' : ''} />
            </label>
          </div>
        </div>
      `;
    }).join('');
  }

  function renderGlobalList() {
    if (!globalListEl) return;
    if (!catalog.length) {
      globalListEl.innerHTML = '<p class="settings-note">还没有注册本地工具。请在下方输入工具目录路径添加。</p>';
      return;
    }
    globalListEl.innerHTML = catalog.map(t => `
      <div class="session-tool-row" data-tool-id="${escapeHtml(t.id)}">
        <div class="session-tool-info">
          <div class="session-tool-title">
            <b>${escapeHtml(t.name)}</b>
            ${t.builtin ? '<span class="channel-badge ok">内置</span>' : ''}
            ${!t.exists ? `<span class="channel-badge warn">${t.builtin ? '未初始化' : '目录不存在'}</span>` : ''}
          </div>
          <div class="session-tool-path" title="${escapeHtml(t.path)}">${escapeHtml(t.path)}</div>
          ${t.description ? `<div class="session-tool-desc">${escapeHtml(t.description)}</div>` : ''}
        </div>
        <div class="session-tool-controls">
          <label class="checkbox-label channel-switch-label" title="新建会话时默认挂载此工具">
            <input type="checkbox" role="switch" data-default-tool="${escapeHtml(t.id)}" ${t.defaultEnabled ? 'checked' : ''} ${t.exists === false ? 'disabled' : ''} />
            <span>默认开启</span>
          </label>
          ${t.builtin ? '' : `<button type="button" class="channel-btn danger" data-delete-tool="${escapeHtml(t.id)}" title="从全局工具库移除">删除</button>`}
        </div>
      </div>
    `).join('');
  }

  function toggleTool(toolId, enabled) {
    const key = currentKey();
    if (!key) {
      toast('请先选择或新建一个会话');
      return;
    }
    const set = getSelectedSet(key, true);
    if (enabled) set.add(toolId);
    else set.delete(toolId);
    renderButton();
    void persistCurrentMounts();
  }

  function migrateNewSession(profileId, newSessionId) {
    if (!profileId || !newSessionId) return;
    const fromKey = `${profileId}:__new__`;
    const toKey = `${profileId}:${newSessionId}`;
    const pending = selectedBySession.get(fromKey);
    if (pending && pending.size) {
      selectedBySession.set(toKey, new Set(pending));
      selectedBySession.delete(fromKey);
    }
    const pendingCtx = channelCtxBySession.get(fromKey);
    if (pendingCtx?.channelId) {
      channelCtxBySession.set(toKey, { ...pendingCtx });
      channelCtxBySession.delete(fromKey);
    }
    hydrateCurrentSession();
    renderButton();
    renderChannelSelectors();
  }

  function buildPromptPrefix() {
    // Injection is now handled authoritatively on the backend in promptService.
    return '';
  }

  openBtn?.addEventListener('click', async () => {
    if (!modal) return;
    modal.classList.remove('hidden');
    await loadCatalog(true);
  });

  closeBtn?.addEventListener('click', () => modal?.classList.add('hidden'));
  modal?.querySelector('.modal-backdrop')?.addEventListener('click', () => modal.classList.add('hidden'));

  manageBtn?.addEventListener('click', () => {
    modal?.classList.add('hidden');
    runtimeOpenBtn?.click();
    document.querySelector('#runtime-modal .settings-nav-btn[data-settings-tab="general"]')?.click();
    void loadCatalog(true);
    requestAnimationFrame(() => {
      globalSection?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  runtimeOpenBtn?.addEventListener('click', () => {
    void loadCatalog(true);
  });

  listEl?.addEventListener('change', (e) => {
    const input = e.target.closest('input[data-toggle-tool]');
    if (!input) return;
    toggleTool(input.dataset.toggleTool, input.checked);
  });

  globalListEl?.addEventListener('change', async (e) => {
    const input = e.target.closest('input[data-default-tool]');
    if (!input) return;
    const id = input.dataset.defaultTool;
    const enabled = input.checked;
    input.disabled = true;
    try {
      const res = await api('/api/tools/defaults', 'PUT', { id, enabled });
      catalog = Array.isArray(res?.tools) ? res.tools : catalog;
      hydrateCurrentSession();
      renderButton();
      renderModalList();
      renderGlobalList();
    } catch (err) {
      input.checked = !enabled;
      toast(err);
    } finally {
      input.disabled = false;
    }
  });

  globalListEl?.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-delete-tool]');
    if (!btn) return;
    const id = btn.dataset.deleteTool;
    btn.disabled = true;
    try {
      const res = await api(`/api/tools/${encodeURIComponent(id)}`, 'DELETE');
      catalog = Array.isArray(res?.tools) ? res.tools : catalog.filter(t => t.id !== id);
      for (const set of selectedBySession.values()) set.delete(id);
      renderButton();
      renderModalList();
      renderGlobalList();
    } catch (err) {
      toast(err);
    } finally {
      btn.disabled = false;
    }
  });

  addBtn?.addEventListener('click', async () => {
    const toolPath = pathInput?.value.trim() || '';
    const toolName = nameInput?.value.trim() || '';
    if (!toolPath) {
      toast('请输入本地工具目录路径');
      return;
    }
    addBtn.disabled = true;
    try {
      const res = await api('/api/tools', 'POST', { path: toolPath, name: toolName });
      catalog = Array.isArray(res?.tools) ? res.tools : catalog;
      if (pathInput) pathInput.value = '';
      if (nameInput) nameInput.value = '';
      renderButton();
      renderModalList();
      renderGlobalList();
      toast(`已添加到全局工具库：${res?.tool?.name || toolPath}`);
    } catch (err) {
      toast(err);
    } finally {
      addBtn.disabled = false;
    }
  });

  channelBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (channelsUnavailable) return;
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
    const cached = playlistsCache.get(ctx.channelId);
    if (!cached || cached.length === 0) {
      await loadPlaylistsForChannel(ctx.channelId, true);
    }
    openChannelMenu('playlist');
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
      if (!cid) {
        channelCtxBySession.delete(key);
        renderChannelSelectors();
        void persistCurrentMounts();
        return;
      }
      const ch = channelsCatalog.find(c => (c.id || c.channel_id) === cid);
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
      const pls = playlistsCache.get(ctx.channelId) || [];
      const pl = pls.find(p => p.id === pid);
      ctx.playlistId = pid;
      ctx.playlistTitle = pl?.title || '';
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

  // CompShare AccessKey configuration
  const csStatus = $('#compshare-status');
  const csPubInput = $('#compshare-public-key');
  const csPrivInput = $('#compshare-private-key');
  const csSaveBtn = $('#compshare-save-btn');
  const csImportBtn = $('#compshare-import-btn');
  const csImportFile = $('#compshare-import-file');
  const csClearBtn = $('#compshare-clear-btn');
  const csNote = $('#compshare-note');

  function renderCompshareStatus(cfg) {
    if (!csStatus) return;
    if (cfg?.configured) {
      csStatus.textContent = `已配置 · ${cfg.publicKeyMasked || cfg.currentProfile || 'default'}`;
      csClearBtn?.classList.toggle('hidden', cfg.source !== 'file');
    } else {
      csStatus.textContent = '未配置';
      csClearBtn?.classList.add('hidden');
    }
  }

  async function loadCompshareConfig() {
    if (!csStatus) return;
    try {
      renderCompshareStatus(await api('/api/tools/compshare-config'));
    } catch {
      // ignore initial load error
    }
  }

  csSaveBtn?.addEventListener('click', async () => {
    const publicKey = (csPubInput?.value || '').trim();
    const privateKey = (csPrivInput?.value || '').trim();
    if (!publicKey || !privateKey) {
      if (csNote) csNote.textContent = '请填写 AccessKey ID 和 AccessKey Secret';
      return;
    }
    csSaveBtn.disabled = true;
    try {
      const cfg = await api('/api/tools/compshare-config', 'PUT', { publicKey, privateKey });
      renderCompshareStatus(cfg);
      if (csPubInput) csPubInput.value = '';
      if (csPrivInput) csPrivInput.value = '';
      if (csNote) csNote.textContent = `已写入 ${cfg.configPath}`;
    } catch (err) {
      if (csNote) csNote.textContent = err?.message || '保存失败';
    } finally {
      csSaveBtn.disabled = false;
    }
  });

  csImportBtn?.addEventListener('click', () => {
    csImportFile?.click();
  });

  csImportFile?.addEventListener('change', async () => {
    const file = csImportFile.files?.[0];
    csImportFile.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const cfg = await api('/api/tools/compshare-config/import', 'POST', { text });
      renderCompshareStatus(cfg);
      if (csNote) csNote.textContent = `已导入并写入 ${cfg.configPath}`;
    } catch (err) {
      if (csNote) csNote.textContent = err?.message || '导入失败';
    }
  });

  csClearBtn?.addEventListener('click', async () => {
    csClearBtn.disabled = true;
    try {
      const cfg = await api('/api/tools/compshare-config', 'DELETE');
      renderCompshareStatus(cfg);
      if (csNote) csNote.textContent = '已清除配置';
    } catch (err) {
      if (csNote) csNote.textContent = err?.message || '清除失败';
    } finally {
      csClearBtn.disabled = false;
    }
  });

  // Xiangongyun API Key configuration
  const xgyStatus = $('#xiangongyun-status');
  const xgyKeyInput = $('#xiangongyun-api-key');
  const xgySaveBtn = $('#xiangongyun-save-btn');
  const xgyImportBtn = $('#xiangongyun-import-btn');
  const xgyImportFile = $('#xiangongyun-import-file');
  const xgyClearBtn = $('#xiangongyun-clear-btn');
  const xgyNote = $('#xiangongyun-note');

  function renderXiangongyunStatus(cfg) {
    if (!xgyStatus) return;
    if (cfg?.configured) {
      xgyStatus.textContent = `已配置 · ${cfg.apiKeyMasked || 'API Key'}`;
      xgyClearBtn?.classList.toggle('hidden', cfg.source !== 'file');
    } else {
      xgyStatus.textContent = '未配置';
      xgyClearBtn?.classList.add('hidden');
    }
  }

  async function loadXiangongyunConfig() {
    if (!xgyStatus) return;
    try {
      renderXiangongyunStatus(await api('/api/tools/xiangongyun-config'));
    } catch {
      // ignore initial load error
    }
  }

  xgySaveBtn?.addEventListener('click', async () => {
    const apiKey = (xgyKeyInput?.value || '').trim();
    if (!apiKey) {
      if (xgyNote) xgyNote.textContent = '请填写仙宫云 API Key';
      return;
    }
    xgySaveBtn.disabled = true;
    try {
      const cfg = await api('/api/tools/xiangongyun-config', 'PUT', { apiKey });
      renderXiangongyunStatus(cfg);
      if (xgyKeyInput) xgyKeyInput.value = '';
      if (xgyNote) xgyNote.textContent = `已写入 ${cfg.configPath}`;
    } catch (err) {
      if (xgyNote) xgyNote.textContent = err?.message || '保存失败';
    } finally {
      xgySaveBtn.disabled = false;
    }
  });

  xgyImportBtn?.addEventListener('click', () => {
    xgyImportFile?.click();
  });

  xgyImportFile?.addEventListener('change', async () => {
    const file = xgyImportFile.files?.[0];
    xgyImportFile.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const cfg = await api('/api/tools/xiangongyun-config/import', 'POST', { text });
      renderXiangongyunStatus(cfg);
      if (xgyNote) xgyNote.textContent = `已导入并写入 ${cfg.configPath}`;
    } catch (err) {
      if (xgyNote) xgyNote.textContent = err?.message || '导入失败';
    }
  });

  xgyClearBtn?.addEventListener('click', async () => {
    xgyClearBtn.disabled = true;
    try {
      const cfg = await api('/api/tools/xiangongyun-config', 'DELETE');
      renderXiangongyunStatus(cfg);
      if (xgyNote) xgyNote.textContent = '已清除配置';
    } catch (err) {
      if (xgyNote) xgyNote.textContent = err?.message || '清除失败';
    } finally {
      xgyClearBtn.disabled = false;
    }
  });

  // Initial background load so chips/button work immediately
  void loadCatalog(false);
  void loadChannelsCatalog();
  void loadCompshareConfig();
  void loadXiangongyunConfig();

  return {
    syncSession: () => {
      hydrateCurrentSession();
      renderButton();
      renderChannelSelectors();
      if (modal && !modal.classList.contains('hidden')) renderModalList();
    },
    migrateNewSession,
    buildPromptPrefix,
  };
}
