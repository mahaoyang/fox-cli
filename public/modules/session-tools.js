import { api } from './api.js';
import { captureNotificationScope, scopedNotificationError } from './notifications.js';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function displayToolName(tool) {
  return tool?.displayName || tool?.name || '未命名工具';
}

export function createSessionTools({ $, toast, selected, bindMountContext }) {
  const openBtn = $('#session-tools-btn');
  const countEl = $('#session-tools-count');
  const modal = $('#session-tools-modal');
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
  const mountWrites = new Map();
  const selectedBySession = new Map(); // key -> Set<toolId>

  const currentKey = () => {
    const item = selected?.();
    if (!item?.id) return '';
    return `${item.id}:${item.sessionId || '__new__'}`;
  };

  const context = bindMountContext?.({ currentKey, persistCurrentMounts, linkTools });

  // The caller persists the mounts together with its channel change.
  function linkTools(toolKeys, enabled) {
    const set = getSelectedSet(currentKey(), true);
    if (!set) return;
    for (const tool of catalog) {
      if (tool.exists === false || !(toolKeys.includes(tool.id) || toolKeys.includes(tool.name))) continue;
      if (enabled) set.add(tool.id);
      else set.delete(tool.id);
    }
    renderButton();
    renderModalList();
  }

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
      context?.hydrate(cur.key, mounts);
    } else if (cur.target) {
      if (cur.sessionId === '@new') {
        const defaults = getDefaultToolIds();
        if (defaults.length) selectedBySession.set(cur.key, new Set(defaults));
        else selectedBySession.delete(cur.key);
      } else {
        selectedBySession.delete(cur.key);
      }
      context?.hydrate(cur.key);
    }
  }

  async function persistCurrentMounts() {
    const cur = currentTarget();
    if (!cur) return;
    const selectedTools = [...(selectedBySession.get(cur.key) || [])];
    const mountsPayload = { selectedTools, ...context?.patch(cur.key) };
    if (cur.target) {
      cur.target.workState = {
        ...(cur.target.workState || {}),
        mounts: {
          ...(cur.target.workState?.mounts || {}),
          ...mountsPayload,
          ...(mountsPayload.contexts ? {
            contexts: { ...cur.target.workState?.mounts?.contexts, ...mountsPayload.contexts },
          } : {}),
        },
      };
    }
    const scope = captureNotificationScope();
    const previous = mountWrites.get(cur.key);
    const write = (previous ? previous.catch(() => {}) : Promise.resolve())
      .then(() => api(`/api/instances/${encodeURIComponent(cur.item.id)}/work-state`, 'PATCH', {
        sessionId: cur.sessionId,
        value: { mounts: mountsPayload },
      })).catch(error => { throw scopedNotificationError(error, scope); });
    mountWrites.set(cur.key, write);
    try {
      await write;
    } catch (err) {
      if (mountWrites.get(cur.key) === write) toast(err);
    } finally {
      if (mountWrites.get(cur.key) === write) mountWrites.delete(cur.key);
    }
  }

  async function flushMounts(profileId, sessionId) {
    const key = `${profileId}:${sessionId || '__new__'}`;
    while (mountWrites.has(key)) {
      const write = mountWrites.get(key);
      try {
        await write;
      } catch (error) {
        if (!mountWrites.has(key) || mountWrites.get(key) === write) throw error;
      }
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
            <label class="checkbox-label inline-switch" title="挂载到当前会话">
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
            ${t.builtin ? '<span class="status-badge ok">内置</span>' : t.detected ? '<span class="status-badge ok">本机</span>' : ''}
            ${!t.exists ? `<span class="status-badge warn">${t.builtin ? '未初始化' : '目录不存在'}</span>` : ''}
          </div>
          <div class="session-tool-path" title="${escapeHtml(t.path)}">${escapeHtml(t.path)}</div>
          ${t.description ? `<div class="session-tool-desc">${escapeHtml(t.description)}</div>` : ''}
        </div>
        <div class="session-tool-controls">
          <label class="checkbox-label inline-switch" title="新建会话时默认挂载此工具">
            <input type="checkbox" role="switch" data-default-tool="${escapeHtml(t.id)}" ${t.defaultEnabled ? 'checked' : ''} ${t.exists === false ? 'disabled' : ''} />
            <span>默认开启</span>
          </label>
          ${t.builtin || t.detected ? '' : `<button type="button" class="compact-action danger" data-delete-tool="${escapeHtml(t.id)}" title="从全局工具库移除">删除</button>`}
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
    context?.migrate(fromKey, toKey);
    hydrateCurrentSession();
    renderButton();
    context?.render();
  }

  // A light popover above the button: the list is short, so no modal is needed.
  const closePopover = () => modal?.classList.add('hidden');
  function placePopover() {
    const box = openBtn.getBoundingClientRect(), width = modal.offsetWidth;
    modal.style.left = `${Math.max(12, Math.min(innerWidth - width - 12, box.left + box.width / 2 - width / 2))}px`;
    modal.style.bottom = `${innerHeight - box.top + 8}px`;
  }
  openBtn?.addEventListener('click', async () => {
    if (!modal) return;
    if (!modal.classList.contains('hidden')) return closePopover();
    modal.classList.remove('hidden');
    placePopover();
    await loadCatalog(true);
  });
  document.addEventListener('pointerdown', event => {
    if (modal && !modal.classList.contains('hidden') && !modal.contains(event.target) && !openBtn?.contains(event.target)) closePopover();
  }, true);
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !modal || modal.classList.contains('hidden')) return;
    closePopover();
    openBtn?.focus();
  }, true);
  window.addEventListener('resize', closePopover);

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

  // Initial background load so chips/button work immediately
  void loadCatalog(false);

  return {
    syncSession: () => {
      hydrateCurrentSession();
      renderButton();
      context?.render();
      if (modal && !modal.classList.contains('hidden')) renderModalList();
    },
    migrateNewSession,
    flushMounts,
  };
}
