import { api } from './api.js';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function createSessionTools({ $, toast, selected }) {
  const openBtn = $('#session-tools-btn');
  const chipsEl = $('#session-tools-chips');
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
  let loaded = false;
  const selectedBySession = new Map(); // key -> Set<toolId>
  const injectedBySession = new Map(); // key -> Set<toolId>

  const currentKey = () => {
    const item = selected?.();
    if (!item?.id) return '';
    return `${item.id}:${item.sessionId || '__new__'}`;
  };

  const getSelectedSet = (key = currentKey(), create = false) => {
    if (!key) return null;
    let set = selectedBySession.get(key);
    if (!set && create) {
      set = new Set();
      selectedBySession.set(key, set);
    }
    return set || null;
  };

  const getInjectedSet = (key, create = false) => {
    if (!key) return null;
    let set = injectedBySession.get(key);
    if (!set && create) {
      set = new Set();
      injectedBySession.set(key, set);
    }
    return set || null;
  };

  async function loadCatalog(force = false) {
    if (loaded && !force) return catalog;
    try {
      const res = await api('/api/tools');
      catalog = Array.isArray(res?.tools) ? res.tools : [];
      loaded = true;
    } catch (err) {
      if (force) toast(err);
    }
    renderButtonAndChips();
    renderModalList();
    renderGlobalList();
    return catalog;
  }

  function renderButtonAndChips() {
    const key = currentKey();
    const set = getSelectedSet(key);
    const activeTools = set ? catalog.filter(t => set.has(t.id)) : [];

    if (openBtn) {
      openBtn.textContent = activeTools.length ? `工具 (${activeTools.length})` : '工具';
      openBtn.classList.toggle('is-active', activeTools.length > 0);
    }

    if (!chipsEl) return;
    if (!activeTools.length) {
      chipsEl.classList.add('hidden');
      chipsEl.innerHTML = '';
      return;
    }

    chipsEl.classList.remove('hidden');
    chipsEl.innerHTML = activeTools.map(t => `
      <span class="session-tool-chip" title="${escapeHtml(t.path)}">
        <span class="session-tool-chip-name">${escapeHtml(t.name)}</span>
        <button type="button" class="session-tool-chip-remove" data-remove-tool="${escapeHtml(t.id)}" aria-label="移除 ${escapeHtml(t.name)}">×</button>
      </span>
    `).join('');
  }

  function renderModalList() {
    if (!listEl) return;
    if (!catalog.length) {
      listEl.innerHTML = '<p class="settings-note">还没有可用的本地工具。请点击右上角「全局管理」或到设置 → 本地工具库中添加。</p>';
      return;
    }
    const key = currentKey();
    const set = getSelectedSet(key);
    listEl.innerHTML = catalog.map(t => {
      const checked = Boolean(set?.has(t.id));
      return `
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
            <label class="checkbox-label channel-switch-label" title="挂载到当前会话">
              <input type="checkbox" role="switch" data-toggle-tool="${escapeHtml(t.id)}" ${checked ? 'checked' : ''} ${!t.exists ? 'disabled' : ''} />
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
    renderButtonAndChips();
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
    renderButtonAndChips();
  }

  function buildPromptPrefix(profileId, sessionId) {
    if (!profileId || !sessionId) return '';
    const key = `${profileId}:${sessionId}`;
    const selectedSet = getSelectedSet(key);
    if (!selectedSet || !selectedSet.size) return '';
    const injectedSet = getInjectedSet(key, true);
    const toInject = catalog.filter(t => selectedSet.has(t.id) && !injectedSet.has(t.id) && t.exists);
    if (!toInject.length) return '';

    for (const t of toInject) injectedSet.add(t.id);
    const lines = toInject.map(t => {
      const contract = t.contractPath ? `（先阅读契约：${t.contractPath}）` : '';
      const desc = t.description ? ` — ${t.description}` : '';
      return `- ${t.name}: ${t.path}${contract}${desc}`;
    });
    return `[本会话按需挂载的本地工具]\n${lines.join('\n')}\n\n`;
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
    void loadCatalog(true);
    requestAnimationFrame(() => {
      globalSection?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  runtimeOpenBtn?.addEventListener('click', () => {
    void loadCatalog(true);
  });

  chipsEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-remove-tool]');
    if (!btn) return;
    toggleTool(btn.dataset.removeTool, false);
    renderModalList();
  });

  listEl?.addEventListener('change', (e) => {
    const input = e.target.closest('input[data-toggle-tool]');
    if (!input) return;
    toggleTool(input.dataset.toggleTool, input.checked);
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
      renderButtonAndChips();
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
      renderButtonAndChips();
      renderModalList();
      renderGlobalList();
      toast(`已添加到全局工具库：${res?.tool?.name || toolPath}`);
    } catch (err) {
      toast(err);
    } finally {
      addBtn.disabled = false;
    }
  });

  // Initial background load so chips/button work immediately
  void loadCatalog(false);

  return {
    syncSession: () => {
      renderButtonAndChips();
      if (modal && !modal.classList.contains('hidden')) renderModalList();
    },
    migrateNewSession,
    buildPromptPrefix,
  };
}
