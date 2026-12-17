import { api } from '../../modules/api.js';
import { insertComponent, loadComponentStyle } from '../../core/component-slots.js';

function downloadJson(filename, data) {
  const url = URL.createObjectURL(new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: filename });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function bindToolSettings($, { id, fields, optional = [], required, label, onRender }) {
  const status = $(`#${id}-status`);
  if (!status) return;
  const note = $(`#${id}-note`);
  const save = $(`#${id}-save-btn`);
  const clear = $(`#${id}-clear-btn`);
  const importButton = $(`#${id}-import-btn`);
  const exportButton = $(`#${id}-export-btn`);
  const importFile = $(`#${id}-import-file`);
  const inputs = Object.entries(fields).map(([key, field]) => [key, $(`#${id}-${field}`)]);
  const endpoint = `/api/tools/${id}-config`;
  let revision = 0;
  let writing = false;

  function render(config) {
    status.textContent = config.configured ? `已配置 · ${label(config)}` : '未配置';
    exportButton?.classList.toggle('hidden', !config.configured);
    clear?.classList.toggle('hidden', !config.configured || config.source !== 'file');
    onRender?.(config);
  }

  async function change(operation, failure) {
    if (writing) return;
    writing = true;
    revision++;
    for (const button of [save, clear, importButton, exportButton]) if (button) button.disabled = true;
    try { await operation(); }
    catch (error) { if (note) note.textContent = error.message || failure; }
    finally {
      writing = false;
      for (const button of [save, clear, importButton, exportButton]) if (button) button.disabled = false;
    }
  }

  save?.addEventListener('click', () => {
    const values = Object.fromEntries(inputs.map(([key, input]) => [key, input?.value.trim() || '']));
    if (Object.entries(values).some(([key, value]) => !optional.includes(key) && !value)) {
      if (note) note.textContent = required;
      return;
    }
    void change(async () => {
      const config = await api(endpoint, 'PUT', values);
      render(config);
      for (const [key, input] of inputs) if (input?.value.trim() === values[key] && !optional.includes(key)) input.value = '';
      if (note) note.textContent = `已写入 ${config.configPath}`;
    }, '保存失败');
  });

  importButton?.addEventListener('click', () => importFile?.click());
  exportButton?.addEventListener('click', () => {
    void change(async () => {
      const payload = await api(`${endpoint}/export`);
      downloadJson(`${id}-config.json`, payload);
      if (note) note.textContent = `已导出 ${id}-config.json`;
    }, '导出失败');
  });
  importFile?.addEventListener('change', () => {
    const file = importFile.files?.[0];
    importFile.value = '';
    if (!file) return;
    void change(async () => {
      const config = await api(`${endpoint}/import`, 'POST', { text: await file.text() });
      render(config);
      if (note) note.textContent = `已导入并写入 ${config.configPath}`;
    }, '导入失败');
  });
  clear?.addEventListener('click', () => {
    void change(async () => {
      render(await api(endpoint, 'DELETE'));
      if (note) note.textContent = '已清除配置';
    }, '清除失败');
  });

  const initialRevision = revision;
  void api(endpoint).then(config => {
    if (revision === initialRevision) render(config);
  }).catch(() => {});
}

function bindFeaturizeSettings($) {
  const provider = document.createElement('div');
  provider.className = 'cloud-provider-item';
  provider.innerHTML = `
    <div class="cloud-provider-head">
      <span>Featurize <span id="featurize-status" class="settings-note" role="status">待查询</span></span>
      <button id="featurize-refresh" class="secondary-button small" type="button">查询状态</button>
    </div>
    <a id="featurize-install" class="settings-note hidden" href="https://docs.featurize.cn/docs/manual/ai-assistant" target="_blank" rel="noopener noreferrer">在 WSL 安装并连接 Featurize</a>
    <div id="featurize-details" class="settings-note"></div>`;
  $('#cloud-providers-section .cloud-provider-list').append(provider);
  const status = $('#featurize-status');
  const button = $('#featurize-refresh');
  const install = $('#featurize-install');
  const details = $('#featurize-details');
  const price = value => value === null ? '—' : `¥${value}/小时`;
  const list = labels => {
    const element = document.createElement('ul');
    for (const label of labels) {
      const row = document.createElement('li');
      row.textContent = label;
      element.append(row);
    }
    return element;
  };

  button.addEventListener('click', async () => {
    button.disabled = true;
    status.textContent = '查询中…';
    install.classList.add('hidden');
    details.replaceChildren();
    try {
      const data = await api('/api/tools/featurize-status', 'GET', undefined, { timeout: 30000, retry: false });
      if (data.status === 'uninstalled') {
        status.textContent = '未安装';
        install.classList.remove('hidden');
        return;
      }
      status.textContent = data.name ? `已连接 · ${data.name}` : '已连接';
      const overview = document.createElement('div');
      const balance = data.balance === null ? '—' : `¥${data.balance.toFixed(2)}`;
      overview.textContent = `余额 ${balance} · ${data.instances.length} 台实例 · ${data.queueCount} 个排队`;
      details.append(overview);
      if (data.instances.length) details.append(list(data.instances.map(item => [
        item.name || item.id, item.status, item.gpu && `${item.gpu}${item.units ? ` × ${item.units}` : ''}`,
        price(item.price), item.dueAt && `到期 ${item.dueAt}`,
      ].filter(Boolean).join(' · '))));
      const catalog = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = '机型与参考价格';
      catalog.append(summary);
      catalog.append(data.catalog.length ? list(data.catalog.map(item =>
        `${item.type} · 可用 ${item.available ?? '—'} · ${price(item.price)}`)) : '暂无机型');
      details.append(catalog);
    } catch (error) {
      status.textContent = '查询失败';
      details.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}

function formatCompactNumber(value) {
  if (!Number.isFinite(value)) return '—';
  return Number(value).toLocaleString();
}

function formatExpiryMeta(account) {
  if (!account.effectiveExpiresAt) return '到期未知';
  const dateStr = account.effectiveExpiresAt.slice(0, 10);
  const tag = account.effectiveExpiresSource === 'manual' ? '到期' : '重置';
  if (account.daysUntilExpiry == null) return `${tag} ${dateStr}`;
  if (account.daysUntilExpiry <= 0) return `${tag} ${dateStr} · 已到期`;
  return `${tag} ${dateStr} · 剩 ${account.daysUntilExpiry} 天`;
}

function bindElevenLabsSettings($) {
  const section = $('#elevenlabs-config-section');
  if (!section) return;
  const statusEl = $('#elevenlabs-status');
  const noteEl = $('#elevenlabs-note');
  const listEl = $('#elevenlabs-account-list');
  const modeButtons = Array.from(section.querySelectorAll('button[data-el-mode]'));
  const mcpControls = $('#elevenlabs-mcp-controls');
  const mcpUrlSelect = $('#elevenlabs-mcp-url');
  const oauthAddBtn = $('#elevenlabs-oauth-add-btn');
  const oauthBox = $('#elevenlabs-oauth-box');
  const oauthTitle = $('#elevenlabs-oauth-title');
  const oauthUrlInput = $('#elevenlabs-oauth-url');
  const oauthOpenLink = $('#elevenlabs-oauth-open');
  const oauthCopyBtn = $('#elevenlabs-oauth-copy');
  const oauthCancelBtn = $('#elevenlabs-oauth-cancel');
  const labelInput = $('#elevenlabs-label');
  const keyInput = $('#elevenlabs-api-key');
  const expiresInput = $('#elevenlabs-expires-at');
  const addBtn = $('#elevenlabs-add-btn');
  const refreshBtn = $('#elevenlabs-refresh-btn');
  const importBtn = $('#elevenlabs-import-btn');
  const exportBtn = $('#elevenlabs-export-btn');
  const clearBtn = $('#elevenlabs-clear-btn');
  const importFile = $('#elevenlabs-import-file');
  let busy = false;
  let revision = 0;
  let currentConfig = null;
  let activeOAuthJobId = null;
  let oauthPollTimer = null;

  function stopOAuthPoll() {
    if (oauthPollTimer) {
      clearTimeout(oauthPollTimer);
      oauthPollTimer = null;
    }
  }

  function hideOAuthBox() {
    stopOAuthPoll();
    activeOAuthJobId = null;
    oauthBox?.classList.add('hidden');
    if (oauthUrlInput) oauthUrlInput.value = '';
    if (oauthOpenLink) oauthOpenLink.href = '#';
  }

  function setBusy(next) {
    busy = next;
    for (const btn of [addBtn, refreshBtn, importBtn, exportBtn, clearBtn, oauthAddBtn, ...modeButtons]) {
      if (btn) btn.disabled = next;
    }
    if (mcpUrlSelect) mcpUrlSelect.disabled = next;
    listEl?.querySelectorAll('button').forEach(btn => { btn.disabled = next; });
  }

  function render(config) {
    currentConfig = config;
    const mode = config?.mode === 'mcp' ? 'mcp' : 'api';
    const accounts = Array.isArray(config?.accounts) ? config.accounts : [];
    const totalCount = config?.totalCount ?? accounts.length;
    const usableCount = config?.usableCount ?? 0;

    for (const btn of modeButtons) {
      const active = btn.dataset.elMode === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
    }
    mcpControls?.classList.toggle('hidden', mode !== 'mcp');
    if (mcpUrlSelect && config?.mcpUrl) {
      const hasOption = Array.from(mcpUrlSelect.options).some(opt => opt.value === config.mcpUrl);
      if (hasOption) mcpUrlSelect.value = config.mcpUrl;
    }

    const modeTag = mode === 'mcp' ? 'MCP 5折' : 'API';
    if (!config?.configured || totalCount === 0) {
      statusEl.textContent = `${modeTag} · 未配置`;
    } else if (usableCount === 0) {
      statusEl.textContent = `${modeTag} · 0/${totalCount} 可用`;
    } else {
      const rem = config.totalRemaining != null
        ? ` · 剩余 ${formatCompactNumber(config.totalRemaining)}${config.totalLimit ? ` / ${formatCompactNumber(config.totalLimit)}` : ''}`
        : '';
      statusEl.textContent = `${modeTag} · ${usableCount}/${totalCount} 可用${rem}`;
    }

    refreshBtn?.classList.toggle('hidden', totalCount === 0);
    exportBtn?.classList.toggle('hidden', totalCount === 0);
    clearBtn?.classList.toggle('hidden', totalCount === 0 || config?.source !== 'file');

    listEl.replaceChildren();
    if (accounts.length === 0) return;

    const fragment = document.createDocumentFragment();
    for (const acc of accounts) {
      const row = document.createElement('div');
      row.className = 'elevenlabs-account-row';
      if (!acc.usable) row.classList.add('is-inactive');

      const main = document.createElement('div');
      main.className = 'elevenlabs-account-main';

      const top = document.createElement('div');
      top.className = 'elevenlabs-account-top';

      const badge = document.createElement('span');
      badge.className = 'elevenlabs-badge';
      if (acc.priorityRank === 1) {
        badge.classList.add('is-priority');
        badge.textContent = '#1 优先';
      } else if (acc.priorityRank) {
        badge.classList.add('is-ready');
        badge.textContent = `#${acc.priorityRank}`;
      } else if (acc.state === 'expired' || acc.state === 'invalid') {
        badge.classList.add('is-danger');
        badge.textContent = acc.statusText;
      } else if (acc.state === 'exhausted' || acc.state === 'insufficient' || acc.state === 'missing_oauth' || acc.state === 'missing_api_key') {
        badge.classList.add('is-warn');
        badge.textContent = acc.statusText;
      } else {
        badge.classList.add('is-muted');
        badge.textContent = acc.statusText;
      }
      top.append(badge);

      const title = document.createElement('strong');
      title.className = 'elevenlabs-account-label';
      title.textContent = acc.label || '未命名账户';
      top.append(title);

      if (acc.hasOAuth) {
        const mcpTag = document.createElement('span');
        mcpTag.className = `elevenlabs-cred-tag${acc.oauth?.invalid ? ' is-danger' : ' is-ok'}`;
        mcpTag.textContent = acc.oauth?.invalid ? 'MCP 失效' : 'MCP';
        top.append(mcpTag);
      }

      if (acc.apiKeyMasked) {
        const keyCode = document.createElement('code');
        keyCode.className = 'elevenlabs-account-key';
        keyCode.textContent = acc.apiKeyMasked;
        top.append(keyCode);
      }

      if (acc.quota?.tier) {
        const tier = document.createElement('span');
        tier.className = 'elevenlabs-tier';
        tier.textContent = acc.quota.tier;
        top.append(tier);
      }
      main.append(top);

      const meta = document.createElement('div');
      meta.className = 'elevenlabs-account-meta';
      const parts = [];
      if (acc.quota?.remaining != null && acc.quota?.characterLimit != null) {
        parts.push(`剩余 ${formatCompactNumber(acc.quota.remaining)} / ${formatCompactNumber(acc.quota.characterLimit)}`);
      } else if (acc.quota?.remaining != null) {
        parts.push(`剩余 ${formatCompactNumber(acc.quota.remaining)}`);
      } else {
        parts.push('额度待自省');
      }
      parts.push(formatExpiryMeta(acc));
      if (acc.usesOverage) parts.push('将走超额计费');
      if (acc.expiredReason) parts.push(acc.expiredReason);
      else if (acc.quota?.error) parts.push(acc.quota.error);
      meta.textContent = parts.join(' · ');
      main.append(meta);

      const actions = document.createElement('div');
      actions.className = 'elevenlabs-account-actions';

      if (config.source === 'file' && !acc.expired && (mode === 'mcp' || !acc.hasOAuth || acc.oauth?.invalid)) {
        const oauthBtn = document.createElement('button');
        oauthBtn.type = 'button';
        oauthBtn.className = 'secondary-button small';
        oauthBtn.textContent = acc.hasOAuth && !acc.oauth?.invalid ? '重授' : '授权';
        oauthBtn.title = acc.hasOAuth ? '重新进行 ElevenLabs MCP OAuth 授权' : '为该账户绑定 ElevenLabs MCP OAuth 授权';
        oauthBtn.dataset.elAction = 'oauth';
        oauthBtn.dataset.id = acc.id;
        actions.append(oauthBtn);
      }

      const singleRefresh = document.createElement('button');
      singleRefresh.type = 'button';
      singleRefresh.className = 'secondary-button small';
      singleRefresh.textContent = '自省';
      singleRefresh.title = '立即查询该账户最新额度与到期状态';
      singleRefresh.dataset.elAction = 'refresh';
      singleRefresh.dataset.id = acc.id;
      actions.append(singleRefresh);

      if (config.source === 'file') {
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'secondary-button small';
        toggleBtn.textContent = acc.enabled ? '停用' : '启用';
        toggleBtn.dataset.elAction = 'toggle';
        toggleBtn.dataset.id = acc.id;
        toggleBtn.dataset.enabled = acc.enabled ? '1' : '0';
        actions.append(toggleBtn);

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'secondary-button small';
        delBtn.textContent = '删除';
        delBtn.dataset.elAction = 'delete';
        delBtn.dataset.id = acc.id;
        actions.append(delBtn);
      }

      row.append(main, actions);
      fragment.append(row);
    }
    listEl.append(fragment);
  }

  async function run(operation, failure) {
    if (busy) return;
    setBusy(true);
    revision++;
    try { await operation(); }
    catch (error) { if (noteEl) noteEl.textContent = error.message || failure; }
    finally { setBusy(false); }
  }

  async function startOAuthFlow({ accountId = null, label = '', expiresAt = '' } = {}) {
    await run(async () => {
      if (activeOAuthJobId) {
        await api(`/api/elevenlabs/oauth/jobs/${encodeURIComponent(activeOAuthJobId)}/cancel`, 'POST', {}).catch(() => {});
        hideOAuthBox();
      }
      if (noteEl) noteEl.textContent = '正在准备 ElevenLabs MCP OAuth 授权链接…';
      const job = await api('/api/elevenlabs/oauth/start', 'POST', {
        ...(accountId ? { accountId } : {}),
        ...(label ? { label } : {}),
        ...(expiresAt ? { expiresAt } : {}),
      }, { timeout: 15000, retry: false });

      activeOAuthJobId = job.jobId;
      if (oauthTitle) {
        oauthTitle.textContent = accountId ? '请打开链接完成该账户的 MCP OAuth 授权' : '请打开链接完成新 MCP 账户的 OAuth 授权';
      }
      if (oauthUrlInput) oauthUrlInput.value = job.authUrl || '';
      if (oauthOpenLink) oauthOpenLink.href = job.authUrl || '#';
      oauthBox?.classList.remove('hidden');
      if (noteEl) noteEl.textContent = '等待浏览器完成 ElevenLabs OAuth 授权…';

      const poll = async () => {
        if (!activeOAuthJobId || activeOAuthJobId !== job.jobId) return;
        try {
          const state = await api(`/api/elevenlabs/oauth/jobs/${encodeURIComponent(job.jobId)}`, 'GET', undefined, { timeout: 10000, retry: false });
          if (state.status === 'pending') {
            oauthPollTimer = setTimeout(() => void poll(), 1500);
            return;
          }
          hideOAuthBox();
          if (state.status === 'completed') {
            if (state.config) render(state.config);
            else render(await api('/api/elevenlabs/accounts'));
            if (labelInput) labelInput.value = '';
            if (expiresInput) expiresInput.value = '';
            if (noteEl) noteEl.textContent = 'ElevenLabs MCP OAuth 授权成功并已完成额度自省';
          } else {
            if (noteEl) noteEl.textContent = state.error || 'OAuth 授权未完成';
          }
        } catch {
          if (activeOAuthJobId === job.jobId) {
            oauthPollTimer = setTimeout(() => void poll(), 2000);
          }
        }
      };
      oauthPollTimer = setTimeout(() => void poll(), 1500);
    }, '启动 MCP OAuth 授权失败');
  }

  for (const btn of modeButtons) {
    btn.addEventListener('click', () => {
      const nextMode = btn.dataset.elMode;
      if (!nextMode || currentConfig?.mode === nextMode) return;
      void run(async () => {
        const config = await api('/api/elevenlabs/settings', 'PATCH', { mode: nextMode });
        render(config);
        if (noteEl) {
          noteEl.textContent = nextMode === 'mcp'
            ? '已切换为 MCP 模式（5折积分），将按到期最早优先使用已授权 MCP 的账户'
            : '已切换为 API 直连模式，将按到期最早优先使用已配置 API Key 的账户';
        }
      }, '切换模式失败');
    });
  }

  mcpUrlSelect?.addEventListener('change', () => {
    const mcpUrl = mcpUrlSelect.value;
    void run(async () => {
      const config = await api('/api/elevenlabs/settings', 'PATCH', { mcpUrl });
      render(config);
      if (noteEl) noteEl.textContent = `已切换 MCP 端点：${mcpUrl}`;
    }, '切换 MCP 端点失败');
  });

  oauthAddBtn?.addEventListener('click', () => {
    void startOAuthFlow({
      label: labelInput?.value.trim() || '',
      expiresAt: expiresInput?.value.trim() || '',
    });
  });

  oauthCopyBtn?.addEventListener('click', async () => {
    const url = oauthUrlInput?.value || '';
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      if (noteEl) noteEl.textContent = '授权链接已复制到剪贴板';
    } catch {
      oauthUrlInput?.select();
      if (noteEl) noteEl.textContent = '请手动复制输入框中的授权链接';
    }
  });

  oauthCancelBtn?.addEventListener('click', () => {
    const jobId = activeOAuthJobId;
    hideOAuthBox();
    if (jobId) {
      void api(`/api/elevenlabs/oauth/jobs/${encodeURIComponent(jobId)}/cancel`, 'POST', {}).catch(() => {});
    }
    if (noteEl) noteEl.textContent = '已取消 ElevenLabs MCP 授权';
  });

  addBtn?.addEventListener('click', () => {
    const apiKey = keyInput?.value.trim() || '';
    if (!apiKey) {
      if (noteEl) noteEl.textContent = '请填写 ElevenLabs API Key';
      return;
    }
    const label = labelInput?.value.trim() || '';
    const expiresAt = expiresInput?.value.trim() || '';
    void run(async () => {
      if (noteEl) noteEl.textContent = '正在保存并自省额度与到期时间…';
      const config = await api('/api/elevenlabs/accounts', 'POST', {
        label,
        apiKey,
        expiresAt: expiresAt || undefined,
      }, { timeout: 25000, retry: false });
      render(config);
      if (labelInput) labelInput.value = '';
      if (keyInput) keyInput.value = '';
      if (expiresInput) expiresInput.value = '';
      const added = config.accounts?.find(acc => acc.id === config.accountId);
      if (added?.expiredReason) {
        if (noteEl) noteEl.textContent = `已保存「${added.label}」，自省提示：${added.expiredReason}`;
      } else if (added?.quota?.error) {
        if (noteEl) noteEl.textContent = `已保存「${added.label}」，自省提示：${added.quota.error}`;
      } else if (added?.state === 'missing_oauth') {
        if (noteEl) noteEl.textContent = `已保存「${added.label}」并完成额度自省，当前为 MCP 模式，请点击该行「MCP 授权」绑定 OAuth`;
      } else if (added?.priorityRank) {
        if (noteEl) noteEl.textContent = `已添加「${added.label}」并完成自省，当前优先级 #${added.priorityRank}（按到期最早优先）`;
      } else {
        if (noteEl) noteEl.textContent = `已写入 ${config.configPath}`;
      }
    }, '添加失败');
  });

  refreshBtn?.addEventListener('click', () => {
    void run(async () => {
      if (noteEl) noteEl.textContent = '正在刷新全部账户额度与过期状态…';
      const config = await api('/api/elevenlabs/refresh', 'POST', {}, { timeout: 30000, retry: false });
      render(config);
      if (noteEl) noteEl.textContent = `已完成自省：${config.usableCount}/${config.totalCount} 个账户可用`;
    }, '刷新失败');
  });

  importBtn?.addEventListener('click', () => importFile?.click());
  exportBtn?.addEventListener('click', () => {
    void run(async () => {
      const payload = await api('/api/tools/elevenlabs-config/export');
      downloadJson('elevenlabs-config.json', payload);
      if (noteEl) noteEl.textContent = '已导出 elevenlabs-config.json';
    }, '导出失败');
  });

  importFile?.addEventListener('change', () => {
    const file = importFile.files?.[0];
    importFile.value = '';
    if (!file) return;
    void run(async () => {
      const imported = await api('/api/tools/elevenlabs-config/import', 'POST', { text: await file.text() });
      render(imported);
      if (noteEl) noteEl.textContent = `已导入 ${imported.importedCount || 0} 个账户，正在自省额度…`;
      const refreshed = await api('/api/elevenlabs/refresh', 'POST', {}, { timeout: 30000, retry: false });
      render(refreshed);
      if (noteEl) noteEl.textContent = `已导入并完成自省：${refreshed.usableCount}/${refreshed.totalCount} 个账户可用`;
    }, '导入失败');
  });

  clearBtn?.addEventListener('click', () => {
    void run(async () => {
      hideOAuthBox();
      const config = await api('/api/tools/elevenlabs-config', 'DELETE');
      render(config);
      if (noteEl) noteEl.textContent = '已清空 ElevenLabs 账户配置';
    }, '清空失败');
  });

  listEl?.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-el-action]');
    if (!btn) return;
    const action = btn.dataset.elAction;
    const id = btn.dataset.id;
    if (!id) return;
    if (action === 'oauth') {
      void startOAuthFlow({ accountId: id });
    } else if (action === 'refresh') {
      void run(async () => {
        if (noteEl) noteEl.textContent = '正在自省账户额度…';
        const config = await api('/api/elevenlabs/refresh', 'POST', { id }, { timeout: 20000, retry: false });
        render(config);
        const acc = config.accounts?.find(a => a.id === id);
        if (noteEl) noteEl.textContent = acc ? `已更新「${acc.label}」状态：${acc.statusText}` : '已更新';
      }, '自省失败');
    } else if (action === 'toggle') {
      const nextEnabled = btn.dataset.enabled !== '1';
      void run(async () => {
        const config = await api(`/api/elevenlabs/accounts/${encodeURIComponent(id)}`, 'PATCH', { enabled: nextEnabled });
        render(config);
        if (noteEl) noteEl.textContent = nextEnabled ? '已启用账户并重排优先级' : '已停用账户并重排优先级';
      }, '切换失败');
    } else if (action === 'delete') {
      void run(async () => {
        const config = await api(`/api/elevenlabs/accounts/${encodeURIComponent(id)}`, 'DELETE');
        render(config);
        if (noteEl) noteEl.textContent = '已删除账户';
      }, '删除失败');
    }
  });

  const initialRevision = revision;
  void api('/api/elevenlabs/accounts').then(config => {
    if (revision === initialRevision) render(config);
  }).catch(() => {});
}

export function bindCloudToolSettings($, enabled = () => true) {
  loadComponentStyle(new URL('./cloud-tool-settings.css', import.meta.url));
  insertComponent('general-settings', `<section class="settings-section" id="cloud-providers-section"><h3>云厂商</h3><div class="cloud-provider-list"><div class="cloud-provider-item" id="compshare-config-section"><div class="cloud-provider-head"><span>优云智算 <span id="compshare-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="compshare-import-btn" class="secondary-button small" type="button">导入</button><button id="compshare-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="compshare-clear-btn" class="secondary-button small hidden" type="button">清除</button></div></div><div class="cloud-provider-bar"><input id="compshare-public-key" autocomplete="off" placeholder="AccessKey ID" /><input id="compshare-private-key" type="password" autocomplete="off" placeholder="AccessKey Secret" /><button id="compshare-save-btn" class="primary-button small" type="button">保存</button></div><input id="compshare-import-file" type="file" accept=".json,.txt,.env" hidden><p id="compshare-note" class="settings-note" role="status"></p></div><div class="cloud-provider-item" id="xiangongyun-config-section"><div class="cloud-provider-head"><span>仙宫云 <span id="xiangongyun-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="xiangongyun-import-btn" class="secondary-button small" type="button">导入</button><button id="xiangongyun-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="xiangongyun-clear-btn" class="secondary-button small hidden" type="button">清除</button></div></div><div class="cloud-provider-bar"><input id="xiangongyun-api-key" type="password" autocomplete="off" placeholder="API Key" /><button id="xiangongyun-save-btn" class="primary-button small" type="button">保存</button></div><input id="xiangongyun-import-file" type="file" accept=".json,.txt,.env" hidden><p id="xiangongyun-note" class="settings-note" role="status"></p></div><div class="cloud-provider-item" id="fish-audio-config-section"><div class="cloud-provider-head"><span>Fish Audio <span id="fish-audio-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="fish-audio-test-btn" class="secondary-button small" type="button">测试</button><button id="fish-audio-import-btn" class="secondary-button small" type="button">导入</button><button id="fish-audio-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="fish-audio-clear-btn" class="secondary-button small hidden" type="button">清除</button></div></div><div class="cloud-provider-bar"><input id="fish-audio-api-key" type="password" autocomplete="off" placeholder="API Key" /><button id="fish-audio-save-btn" class="primary-button small" type="button">保存</button></div><input id="fish-audio-import-file" type="file" accept=".json,.txt,.env" hidden><p id="fish-audio-note" class="settings-note" role="status"></p></div><div class="cloud-provider-item" id="elevenlabs-config-section"><div class="cloud-provider-head"><span>ElevenLabs <span id="elevenlabs-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="elevenlabs-refresh-btn" class="secondary-button small hidden" type="button">刷新额度</button><button id="elevenlabs-import-btn" class="secondary-button small" type="button">导入</button><button id="elevenlabs-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="elevenlabs-clear-btn" class="secondary-button small hidden" type="button">清空</button></div></div><div class="elevenlabs-mode-bar"><div class="elevenlabs-mode-switch" role="radiogroup" aria-label="ElevenLabs 调用方式"><button type="button" role="radio" aria-checked="false" data-el-mode="mcp">MCP 5折</button><button type="button" role="radio" aria-checked="true" class="is-active" data-el-mode="api">API</button></div><div id="elevenlabs-mcp-controls" class="elevenlabs-mcp-controls hidden"><select id="elevenlabs-mcp-url" aria-label="ElevenLabs MCP 端点"><option value="https://api.elevenlabs.io/v1/mcp">全功能 MCP</option><option value="https://api.elevenlabs.io/v1/mcp-creative">创意 MCP</option></select><button id="elevenlabs-oauth-add-btn" class="secondary-button small" type="button">OAuth 授权</button></div></div><div id="elevenlabs-oauth-box" class="elevenlabs-oauth-box hidden"><div id="elevenlabs-oauth-title" class="elevenlabs-oauth-title">请打开链接完成 ElevenLabs MCP OAuth 授权</div><div class="cloud-provider-bar"><input id="elevenlabs-oauth-url" type="text" readonly aria-label="ElevenLabs OAuth 授权链接" /><a id="elevenlabs-oauth-open" class="primary-button small" href="#" target="_blank" rel="noopener noreferrer">打开授权页</a><button id="elevenlabs-oauth-copy" class="secondary-button small" type="button">复制</button><button id="elevenlabs-oauth-cancel" class="secondary-button small" type="button">取消</button></div></div><div class="cloud-provider-bar elevenlabs-add-bar"><input id="elevenlabs-label" autocomplete="off" placeholder="备注名（可选）" /><input id="elevenlabs-api-key" type="password" autocomplete="off" placeholder="API Key (sk_...)" /><input id="elevenlabs-expires-at" type="date" autocomplete="off" aria-label="手动到期日（可选）" title="手动到期日（可选，留空自动读取订阅重置/到期时间）" /><button id="elevenlabs-add-btn" class="primary-button small" type="button">添加</button></div><div id="elevenlabs-account-list" class="elevenlabs-account-list"></div><input id="elevenlabs-import-file" type="file" accept=".json,.txt,.env" hidden><p id="elevenlabs-note" class="settings-note" role="status"></p></div><div class="cloud-provider-item" id="github-radar-config-section"><div class="cloud-provider-head"><span>趋势雷达 <span id="github-radar-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="github-radar-import-btn" class="secondary-button small" type="button">导入</button><button id="github-radar-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="github-radar-clear-btn" class="secondary-button small hidden" type="button">清除</button></div></div><div class="cloud-provider-bar"><input id="github-radar-base-url" autocomplete="off" placeholder="HTTPS 云端地址（必填）" /><input id="github-radar-server-ip" autocomplete="off" placeholder="服务器 IP（可选）" title="填写 IPv4 后通过 HTTPS 直连，仍校验云端域名证书" /><input id="github-radar-username" autocomplete="off" placeholder="账号" /><input id="github-radar-password" type="password" autocomplete="off" placeholder="密码" /><button id="github-radar-save-btn" class="primary-button small" type="button">保存</button></div><input id="github-radar-import-file" type="file" accept=".json,.txt,.env" hidden><p id="github-radar-note" class="settings-note" role="status"></p></div></div></section>`, 'cloud-tool-settings');
  if (!enabled('compshare')) $('#compshare-config-section')?.remove();
  if (!enabled('xiangongyun')) $('#xiangongyun-config-section')?.remove();
  if (!enabled('fish-audio')) $('#fish-audio-config-section')?.remove();
  if (!enabled('elevenlabs')) $('#elevenlabs-config-section')?.remove();
  if (!enabled('github-radar')) $('#github-radar-config-section')?.remove();
  if (enabled('featurize')) bindFeaturizeSettings($);
  if (!$('#cloud-providers-section .cloud-provider-item')) $('#cloud-providers-section')?.remove();
  if (enabled('compshare')) bindToolSettings($, {
    id: 'compshare',
    fields: { publicKey: 'public-key', privateKey: 'private-key' },
    required: '请填写 AccessKey ID 和 AccessKey Secret',
    label: config => config.publicKeyMasked || config.currentProfile || 'default',
  });
  if (enabled('xiangongyun')) bindToolSettings($, {
    id: 'xiangongyun',
    fields: { apiKey: 'api-key' },
    required: '请填写仙宫云 API Key',
    label: config => config.apiKeyMasked || 'API Key',
  });
  if (enabled('fish-audio')) {
    bindToolSettings($, {
      id: 'fish-audio',
      fields: { apiKey: 'api-key' },
      required: '请填写 Fish Audio API Key',
      label: config => config.apiKeyMasked || 'API Key',
    });
    const testBtn = $('#fish-audio-test-btn');
    const noteEl = $('#fish-audio-note');
    testBtn?.addEventListener('click', async () => {
      testBtn.disabled = true;
      if (noteEl) noteEl.textContent = '正在测试连接…';
      try {
        await api('/api/fish-audio/test', 'POST', {}, { timeout: 20000, retry: false });
        if (noteEl) noteEl.textContent = '连接正常，API Key 有效';
      } catch (error) {
        if (noteEl) noteEl.textContent = error.message || '连接测试失败';
      } finally {
        testBtn.disabled = false;
      }
    });
  }
  if (enabled('elevenlabs')) bindElevenLabsSettings($);
  if (enabled('github-radar')) bindToolSettings($, {
    id: 'github-radar',
    fields: { baseUrl: 'base-url', serverIp: 'server-ip', username: 'username', password: 'password' },
    optional: ['serverIp'],
    required: '请填写趋势雷达云端地址、账号与密码',
    label: config => [config.username || '云端', config.serverIp && '直连'].filter(Boolean).join(' · '),
    onRender: config => {
      const baseInput = $('#github-radar-base-url');
      if (baseInput) baseInput.value = config.baseUrl || '';
      $('#github-radar-server-ip').value = config.serverIp || '';
    },
  });
}
