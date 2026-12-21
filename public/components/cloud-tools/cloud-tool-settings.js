import { mcpAccountConfig, readCloudBundle } from './cloud-transfer.js';
import { api } from '../../modules/api.js';
import { insertComponent, loadComponentStyle } from '../../core/component-slots.js';
import { extractHy2ProxyNodes } from '../../../shared/policies/proxy-config.js';

function downloadJson(filename, data) {
  const url = URL.createObjectURL(new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: filename });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function bindToolSettings($, transfers, { id, fields, optional = [], required, label, onRender }) {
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

  transfers.set(id, config => {
    revision++;
    render(config);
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
  if (account.daysUntilExpiry == null) return `${dateStr} ${tag}`;
  if (account.daysUntilExpiry <= 0) return `${dateStr} 已到期`;
  return `${dateStr} ${tag} (${account.daysUntilExpiry}天)`;
}

function formatTierLabel(tier) {
  const s = String(tier || '').trim();
  if (!s) return '';
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function bindElevenLabsSettings($, transfers) {
  const section = $('#elevenlabs-config-section');
  if (!section) return;
  const statusEl = $('#elevenlabs-status');
  const noteEl = $('#elevenlabs-note');
  const listEl = $('#elevenlabs-account-list');
  const modeButtons = Array.from(section.querySelectorAll('button[data-el-mode]'));
  const mcpControls = $('#elevenlabs-mcp-controls');
  const mcpCreateBtn = $('#elevenlabs-mcp-create-btn');
  const oauthBox = $('#elevenlabs-oauth-box');
  const oauthTitle = $('#elevenlabs-oauth-title');
  const oauthUrlInput = $('#elevenlabs-oauth-url');
  const oauthOpenLink = $('#elevenlabs-oauth-open');
  const oauthCopyBtn = $('#elevenlabs-oauth-copy');
  const oauthCancelBtn = $('#elevenlabs-oauth-cancel');
  const addBar = $('#elevenlabs-add-bar');
  const apiProxyBar = $('#elevenlabs-api-proxy-bar');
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
  const expandedProxies = new Set();
  const pendingRowNodes = new Map();
  let pendingApiProxy = null;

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
    for (const btn of [addBtn, refreshBtn, importBtn, exportBtn, clearBtn, mcpCreateBtn, ...modeButtons]) {
      if (btn) btn.disabled = next;
    }
    listEl?.querySelectorAll('button, input[type="checkbox"], select').forEach(el => { el.disabled = next; });
    apiProxyBar?.querySelectorAll('button, select').forEach(el => { el.disabled = next; });
  }

  function renderApiProxyBar() {
    if (!apiProxyBar) return;
    apiProxyBar.replaceChildren();
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.json,application/json';
    fileInput.hidden = true;
    fileInput.dataset.elApiProxyFile = '1';

    if (pendingApiProxy && pendingApiProxy.nodes.length > 0) {
      const chip = document.createElement('div');
      chip.className = 'elevenlabs-proxy-chip';
      const info = document.createElement('div');
      info.className = 'elevenlabs-proxy-chip-info';
      const tag = document.createElement('span');
      tag.className = 'elevenlabs-cred-tag is-ok';
      tag.textContent = 'HY2';
      info.append(tag);

      if (pendingApiProxy.nodes.length === 1) {
        const nameEl = document.createElement('span');
        nameEl.className = 'elevenlabs-proxy-chip-label';
        nameEl.textContent = pendingApiProxy.nodes[0].name;
        nameEl.title = pendingApiProxy.nodes[0].name;
        info.append(nameEl);
      } else {
        const sel = document.createElement('select');
        sel.setAttribute('aria-label', '选择 HY2 代理节点');
        sel.dataset.elApiProxySelect = '1';
        pendingApiProxy.nodes.forEach((node, idx) => {
          const opt = document.createElement('option');
          opt.value = String(idx);
          opt.textContent = node.name;
          if (idx === pendingApiProxy.selectedIndex) opt.selected = true;
          sel.append(opt);
        });
        info.append(sel);
      }

      const clearProxyBtn = document.createElement('button');
      clearProxyBtn.type = 'button';
      clearProxyBtn.className = 'secondary-button small';
      clearProxyBtn.textContent = '移除';
      clearProxyBtn.dataset.elApiProxyClear = '1';
      chip.append(info, clearProxyBtn);
      apiProxyBar.append(chip, fileInput);
      return;
    }

    const dz = document.createElement('div');
    dz.className = 'elevenlabs-proxy-dropzone';
    dz.dataset.elApiProxyDrop = '1';
    dz.setAttribute('role', 'button');
    dz.setAttribute('tabindex', '0');
    const txt = document.createElement('span');
    txt.className = 'elevenlabs-proxy-dropzone-text';
    txt.textContent = '拖入 HY2 JSON 代理（可选），或点击选择';
    const hint = document.createElement('span');
    hint.className = 'elevenlabs-proxy-dropzone-hint';
    hint.textContent = '.json';
    dz.append(txt, hint);
    apiProxyBar.append(dz, fileInput);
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
    addBar?.classList.toggle('hidden', mode === 'mcp');
    apiProxyBar?.classList.toggle('hidden', mode === 'mcp');
    if (mode !== 'mcp') renderApiProxyBar();

    if (!config?.configured || totalCount === 0) {
      statusEl.textContent = '未配置';
      statusEl.title = '';
    } else if (usableCount === 0) {
      statusEl.textContent = `0/${totalCount} 可用`;
      statusEl.title = '';
    } else {
      const rem = config.totalRemaining != null ? ` · 余 ${formatCompactNumber(config.totalRemaining)}` : '';
      statusEl.textContent = `${usableCount}/${totalCount} 可用${rem}`;
      statusEl.title = config.totalRemaining != null && config.totalLimit
        ? `可用总剩余 ${formatCompactNumber(config.totalRemaining)} / ${formatCompactNumber(config.totalLimit)}`
        : '';
    }

    refreshBtn?.classList.toggle('hidden', totalCount === 0);
    exportBtn?.classList.toggle('hidden', totalCount === 0);
    clearBtn?.classList.toggle('hidden', totalCount === 0 || config?.source !== 'file');

    const validIds = new Set(accounts.map(a => a.id));
    for (const id of [...expandedProxies]) if (!validIds.has(id)) expandedProxies.delete(id);
    for (const id of [...pendingRowNodes.keys()]) if (!validIds.has(id)) pendingRowNodes.delete(id);

    listEl.replaceChildren();
    if (accounts.length === 0) return;

    const fragment = document.createDocumentFragment();
    for (const acc of accounts) {
      const proxy = acc.proxy || { configured: false, enabled: true, label: '', server: '', serverPort: null };
      const isShell = !acc.hasOAuth && !acc.hasApiKey;
      const needsProxyForAuth = mode === 'mcp' && !acc.hasOAuth && (!proxy.configured || !proxy.enabled);
      const proxyOpen = expandedProxies.has(acc.id);

      const row = document.createElement('div');
      row.className = 'elevenlabs-account-row';
      row.dataset.elProxyDrop = acc.id;
      if (!acc.usable) row.classList.add('is-inactive');

      const head = document.createElement('div');
      head.className = 'elevenlabs-account-head';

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
      } else if (acc.state === 'proxy_disabled' || acc.state === 'exhausted' || acc.state === 'insufficient' || acc.state === 'missing_oauth' || acc.state === 'missing_api_key') {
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

      if (proxy.configured && acc.state !== 'proxy_disabled') {
        const proxyTag = document.createElement('span');
        proxyTag.className = `elevenlabs-cred-tag ${proxy.enabled ? 'is-ok' : 'is-warn'}`;
        proxyTag.textContent = proxy.enabled ? 'HY2' : '代理已停';
        const endpoint = proxy.server ? `${proxy.server}:${proxy.serverPort}` : '';
        proxyTag.title = endpoint && !proxy.label.includes(proxy.server)
          ? `HY2 代理：${proxy.label} (${endpoint})`
          : `HY2 代理：${proxy.label || endpoint}`;
        top.append(proxyTag);
      }

      if (acc.oauth?.invalid) {
        const mcpTag = document.createElement('span');
        mcpTag.className = 'elevenlabs-cred-tag is-danger';
        mcpTag.textContent = '授权失效';
        top.append(mcpTag);
      }

      if (mode === 'api' && acc.apiKeyMasked) {
        const keyCode = document.createElement('code');
        keyCode.className = 'elevenlabs-account-key';
        keyCode.textContent = acc.apiKeyMasked;
        top.append(keyCode);
      }

      if (acc.quota?.tier) {
        const tier = document.createElement('span');
        tier.className = 'elevenlabs-tier';
        tier.textContent = formatTierLabel(acc.quota.tier);
        top.append(tier);
      }
      main.append(top);

      const meta = document.createElement('div');
      meta.className = 'elevenlabs-account-meta';
      let metaText = '';
      if (isShell) {
        if (mode !== 'mcp') {
          metaText = proxy.configured
            ? `HY2 代理 ${proxy.label} · 请切至 MCP 完成授权`
            : '待授权 MCP 壳账户 · 请切至 MCP 配代理并授权';
        } else if (!proxy.configured) {
          metaText = '拖入 HY2 JSON 挂载代理后，再点「授权」同步信息';
        } else if (!proxy.enabled) {
          metaText = `HY2 代理 ${proxy.label} 已暂停（已阻止直连）`;
        } else {
          metaText = `代理 ${proxy.label} 已就绪 · 点「授权」同步信息`;
        }
      } else {
        const parts = [];
        if (acc.quota?.remaining != null && acc.quota?.characterLimit != null) {
          parts.push(`余 ${formatCompactNumber(acc.quota.remaining)} / ${formatCompactNumber(acc.quota.characterLimit)}`);
        } else if (acc.quota?.remaining != null) {
          parts.push(`余 ${formatCompactNumber(acc.quota.remaining)}`);
        } else {
          parts.push('额度待刷新');
        }
        parts.push(formatExpiryMeta(acc));
        if (acc.usesOverage) parts.push('超额计费');
        if (acc.proxyDisabled) parts.push('代理已停（已阻止直连）');
        else if (acc.expiredReason) parts.push(acc.expiredReason);
        else if (acc.quota?.error) parts.push(acc.quota.error);
        metaText = parts.join(' · ');
      }
      meta.textContent = metaText;
      meta.title = metaText;
      main.append(meta);

      const actions = document.createElement('div');
      actions.className = 'elevenlabs-account-actions';

      if (config.source === 'file') {
        const proxyBtn = document.createElement('button');
        proxyBtn.type = 'button';
        proxyBtn.className = needsProxyForAuth ? 'primary-button small' : `secondary-button small${proxyOpen ? ' is-active' : ''}`;
        proxyBtn.textContent = needsProxyForAuth ? '先配代理' : '代理';
        proxyBtn.title = proxy.configured
          ? `管理 HY2 代理（当前：${proxy.label}）`
          : '拖入 HY2 JSON 配置文件为该账户挂载独立代理';
        proxyBtn.dataset.elAction = 'proxy-toggle';
        proxyBtn.dataset.id = acc.id;
        actions.append(proxyBtn);
      }

      if (config.source === 'file' && mode === 'mcp' && acc.enabled && !acc.expired && !acc.proxyDisabled && !needsProxyForAuth) {
        const oauthBtn = document.createElement('button');
        oauthBtn.type = 'button';
        const needAuth = !acc.hasOAuth || acc.oauth?.invalid;
        oauthBtn.className = needAuth ? 'primary-button small' : 'secondary-button small';
        oauthBtn.textContent = needAuth ? '授权' : '重授';
        oauthBtn.title = needAuth ? '通过当前账户代理完成 ElevenLabs MCP OAuth 授权并同步信息' : '重新进行 ElevenLabs MCP OAuth 授权';
        oauthBtn.dataset.elAction = 'oauth';
        oauthBtn.dataset.id = acc.id;
        actions.append(oauthBtn);
      }

      if (config.source === 'file') {
        if (mode === 'mcp' && acc.hasOAuth && !acc.oauth?.invalid) {
          const transfer = document.createElement('button');
          transfer.type = 'button';
          transfer.className = 'secondary-button small';
          transfer.textContent = '导出 MCP';
          transfer.title = '仅导出此账户的 OAuth 和代理配置，供另一台电脑导入';
          transfer.dataset.elAction = 'export-mcp';
          transfer.dataset.id = acc.id;
          actions.append(transfer);
        }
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
        delBtn.className = 'secondary-button small danger';
        delBtn.textContent = '删除';
        delBtn.dataset.elAction = 'delete';
        delBtn.dataset.id = acc.id;
        actions.append(delBtn);
      }

      head.append(main, actions);
      row.append(head);

      if (config.source === 'file' && proxyOpen) {
        const panel = document.createElement('div');
        panel.className = 'elevenlabs-proxy-panel';

        if (proxy.configured) {
          const cur = document.createElement('div');
          cur.className = 'elevenlabs-proxy-current';
          const curMeta = document.createElement('div');
          curMeta.className = 'elevenlabs-proxy-current-meta';
          const curTag = document.createElement('span');
          curTag.className = `elevenlabs-cred-tag ${proxy.enabled ? 'is-ok' : 'is-warn'}`;
          curTag.textContent = 'HY2';
          const curLabel = document.createElement('span');
          curLabel.className = 'elevenlabs-proxy-chip-label';
          const ep = proxy.server ? `${proxy.server}:${proxy.serverPort}` : '';
          curLabel.textContent = ep && !proxy.label.includes(proxy.server) ? `${proxy.label} (${ep})` : (proxy.label || ep);
          curLabel.title = '通过 sing-box 运行，代理暂停或失败时自动阻止直连';
          curMeta.append(curTag, curLabel);

          const curCtrls = document.createElement('div');
          curCtrls.className = 'elevenlabs-proxy-current-controls';
          const toggleLabel = document.createElement('label');
          toggleLabel.className = 'elevenlabs-proxy-toggle';
          const toggleInput = document.createElement('input');
          toggleInput.type = 'checkbox';
          toggleInput.checked = proxy.enabled !== false;
          toggleInput.dataset.elProxyEnable = acc.id;
          toggleLabel.append(toggleInput, document.createTextNode('启用'));

          const clearProxyBtn = document.createElement('button');
          clearProxyBtn.type = 'button';
          clearProxyBtn.className = 'secondary-button small danger';
          clearProxyBtn.textContent = '清除';
          clearProxyBtn.title = '清除代理后该账户将改为直连';
          clearProxyBtn.dataset.elAction = 'proxy-clear';
          clearProxyBtn.dataset.id = acc.id;

          curCtrls.append(toggleLabel, clearProxyBtn);
          cur.append(curMeta, curCtrls);
          panel.append(cur);
        }

        const dz = document.createElement('div');
        dz.className = 'elevenlabs-proxy-dropzone';
        dz.dataset.elProxyPick = acc.id;
        dz.setAttribute('role', 'button');
        dz.setAttribute('tabindex', '0');
        const dzText = document.createElement('span');
        dzText.className = 'elevenlabs-proxy-dropzone-text';
        dzText.textContent = proxy.configured ? '拖入 HY2 JSON 替换代理，或点击选择' : '拖入 HY2 JSON 文件挂载代理，或点击选择';
        const dzHint = document.createElement('span');
        dzHint.className = 'elevenlabs-proxy-dropzone-hint';
        dzHint.textContent = '.json';
        dz.append(dzText, dzHint);

        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = '.json,application/json';
        fileInput.hidden = true;
        fileInput.dataset.elProxyFile = acc.id;

        panel.append(dz, fileInput);

        const pending = pendingRowNodes.get(acc.id);
        if (pending && pending.nodes.length > 1) {
          const picker = document.createElement('div');
          picker.className = 'elevenlabs-proxy-picker';
          const sel = document.createElement('select');
          sel.setAttribute('aria-label', '选择 HY2 代理节点');
          sel.dataset.elProxySelect = acc.id;
          pending.nodes.forEach((node, idx) => {
            const opt = document.createElement('option');
            opt.value = String(idx);
            opt.textContent = node.name;
            if (idx === pending.selectedIndex) opt.selected = true;
            sel.append(opt);
          });
          const saveNodeBtn = document.createElement('button');
          saveNodeBtn.type = 'button';
          saveNodeBtn.className = 'primary-button small';
          saveNodeBtn.textContent = '保存节点';
          saveNodeBtn.dataset.elAction = 'proxy-save-node';
          saveNodeBtn.dataset.id = acc.id;
          const cancelNodeBtn = document.createElement('button');
          cancelNodeBtn.type = 'button';
          cancelNodeBtn.className = 'secondary-button small';
          cancelNodeBtn.textContent = '取消';
          cancelNodeBtn.dataset.elAction = 'proxy-cancel-node';
          cancelNodeBtn.dataset.id = acc.id;
          picker.append(sel, saveNodeBtn, cancelNodeBtn);
          panel.append(picker);
        }

        row.append(panel);
      }

      fragment.append(row);
    }
    listEl.append(fragment);
  }

  async function saveRowProxyNode(id, node) {
    await run(async () => {
      if (noteEl) noteEl.textContent = `正在校验并挂载 HY2 代理「${node.label}」…`;
      const config = await api(`/api/elevenlabs/accounts/${encodeURIComponent(id)}/proxy`, 'PUT', {
        label: node.label,
        outbound: node.outbound,
        enabled: true,
      }, { timeout: 25000, retry: false });
      pendingRowNodes.delete(id);
      const updatedAcc = config.accounts?.find(a => a.id === id);
      if (config.mode === 'mcp' && updatedAcc && !updatedAcc.hasOAuth) {
        expandedProxies.delete(id);
      }
      render(config);
      if (noteEl) {
        noteEl.textContent = config.mode === 'mcp' && updatedAcc && !updatedAcc.hasOAuth
          ? `已通过 sing-box 校验并挂载 HY2 代理「${node.label}」，请点击「授权」同步账户信息`
          : `已通过 sing-box 校验并挂载 HY2 代理「${node.label}」`;
      }
    }, '挂载 HY2 代理失败');
  }

  async function handleRowProxyFile(id, file) {
    if (!file) return;
    if (file.size > 900000) {
      if (noteEl) noteEl.textContent = 'HY2 JSON 文件过大';
      return;
    }
    let nodes;
    try {
      nodes = extractHy2ProxyNodes(await file.text());
    } catch (error) {
      if (noteEl) noteEl.textContent = error.message || '仅支持导入 HY2 JSON 配置文件';
      return;
    }
    if (nodes.length === 1) {
      await saveRowProxyNode(id, nodes[0]);
      return;
    }
    pendingRowNodes.set(id, { nodes, selectedIndex: 0 });
    expandedProxies.add(id);
    if (currentConfig) render(currentConfig);
    if (noteEl) noteEl.textContent = `检测到 ${nodes.length} 个 HY2 节点，请选择节点并点击「保存节点」`;
  }

  async function handleApiProxyFile(file) {
    if (!file) return;
    if (file.size > 900000) {
      if (noteEl) noteEl.textContent = 'HY2 JSON 文件过大';
      return;
    }
    try {
      const nodes = extractHy2ProxyNodes(await file.text());
      pendingApiProxy = { nodes, selectedIndex: 0 };
      renderApiProxyBar();
      if (noteEl) {
        noteEl.textContent = nodes.length > 1
          ? `已载入 ${nodes.length} 个 HY2 节点，添加 API Key 时将挂载所选节点`
          : `已载入 HY2 代理「${nodes[0].label}」，填写 API Key 后点「添加」即可生效`;
      }
    } catch (error) {
      if (noteEl) noteEl.textContent = error.message || '仅支持导入 HY2 JSON 配置文件';
    }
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
            ? '已切换为 MCP 模式，将按到期最早优先使用已授权 MCP 的账户'
            : '已切换为 API 直连模式，将按到期最早优先使用已配置 API Key 的账户';
        }
      }, '切换模式失败');
    });
  }

  mcpCreateBtn?.addEventListener('click', () => {
    void run(async () => {
      const config = await api('/api/elevenlabs/accounts', 'POST', { shell: true }, { timeout: 15000, retry: false });
      if (config.accountId) expandedProxies.add(config.accountId);
      render(config);
      if (noteEl) noteEl.textContent = '已新建账户，请拖入 HY2 JSON 代理后再点击「授权」同步账户信息';
    }, '新建账户失败');
  });

  apiProxyBar?.addEventListener('click', (event) => {
    if (event.target.closest('button[data-el-api-proxy-clear]')) {
      pendingApiProxy = null;
      renderApiProxyBar();
      return;
    }
    if (event.target.closest('[data-el-api-proxy-drop]')) {
      apiProxyBar.querySelector('input[data-el-api-proxy-file]')?.click();
    }
  });
  apiProxyBar?.addEventListener('keydown', (event) => {
    if ((event.key === 'Enter' || event.key === ' ') && event.target.closest('[data-el-api-proxy-drop]')) {
      event.preventDefault();
      apiProxyBar.querySelector('input[data-el-api-proxy-file]')?.click();
    }
  });
  apiProxyBar?.addEventListener('change', (event) => {
    const fileInput = event.target.closest('input[data-el-api-proxy-file]');
    if (fileInput) {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      void handleApiProxyFile(file);
      return;
    }
    const sel = event.target.closest('select[data-el-api-proxy-select]');
    if (sel && pendingApiProxy) {
      pendingApiProxy.selectedIndex = Math.max(0, Number(sel.value) || 0);
    }
  });
  apiProxyBar?.addEventListener('dragover', (event) => {
    const dz = event.target.closest('[data-el-api-proxy-drop]');
    if (!dz) return;
    event.preventDefault();
    dz.classList.add('is-dragover');
  });
  apiProxyBar?.addEventListener('dragleave', (event) => {
    const dz = event.target.closest('[data-el-api-proxy-drop]');
    if (!dz || dz.contains(event.relatedTarget)) return;
    dz.classList.remove('is-dragover');
  });
  apiProxyBar?.addEventListener('drop', (event) => {
    const dz = event.target.closest('[data-el-api-proxy-drop]');
    if (!dz) return;
    event.preventDefault();
    dz.classList.remove('is-dragover');
    const file = event.dataTransfer?.files?.[0];
    if (file) void handleApiProxyFile(file);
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
    const pickedProxy = pendingApiProxy?.nodes?.[pendingApiProxy.selectedIndex || 0] || null;
    void run(async () => {
      if (noteEl) {
        noteEl.textContent = pickedProxy
          ? `正在校验 HY2 代理「${pickedProxy.label}」并自省额度…`
          : '正在保存并自省额度与到期时间…';
      }
      const config = await api('/api/elevenlabs/accounts', 'POST', {
        label,
        apiKey,
        expiresAt: expiresAt || undefined,
        ...(pickedProxy ? { proxy: { label: pickedProxy.label, outbound: pickedProxy.outbound, enabled: true } } : {}),
      }, { timeout: 30000, retry: false });
      pendingApiProxy = null;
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
        if (noteEl) noteEl.textContent = `已保存「${added.label}」并完成额度自省，当前为 MCP 模式，请先挂载代理再点「授权」`;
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
    const pick = event.target.closest('[data-el-proxy-pick]');
    if (pick) {
      const id = pick.dataset.elProxyPick;
      const row = pick.closest('.elevenlabs-account-row');
      row?.querySelector(`input[data-el-proxy-file="${CSS.escape(id)}"]`)?.click();
      return;
    }
    const btn = event.target.closest('button[data-el-action]');
    if (!btn) return;
    const action = btn.dataset.elAction;
    const id = btn.dataset.id;
    if (!id) return;
    if (action === 'proxy-toggle') {
      if (expandedProxies.has(id)) expandedProxies.delete(id);
      else expandedProxies.add(id);
      if (currentConfig) render(currentConfig);
    } else if (action === 'proxy-save-node') {
      const pending = pendingRowNodes.get(id);
      const node = pending?.nodes?.[pending.selectedIndex || 0];
      if (node) void saveRowProxyNode(id, node);
    } else if (action === 'proxy-cancel-node') {
      pendingRowNodes.delete(id);
      if (currentConfig) render(currentConfig);
    } else if (action === 'proxy-clear') {
      void run(async () => {
        const config = await api(`/api/elevenlabs/accounts/${encodeURIComponent(id)}/proxy`, 'PUT', { clear: true });
        pendingRowNodes.delete(id);
        render(config);
        if (noteEl) noteEl.textContent = '已清除该账户 HY2 代理（已改为直连）';
      }, '清除代理失败');
    } else if (action === 'export-mcp') {
      if (!window.confirm('文件含此账户的明文 OAuth 令牌和代理凭据。请仅传给可信设备，导入后删除。继续导出？')) return;
      void run(async () => {
        const payload = await api('/api/tools/elevenlabs-config/export');
        downloadJson('elevenlabs-mcp.json', mcpAccountConfig(payload, id));
        noteEl.textContent = '在另一台电脑的「云厂商 → ElevenLabs → 导入」选择此文件。授权失效时请重新授权。';
      }, '导出 MCP 失败');
    } else if (action === 'oauth') {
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
        expandedProxies.delete(id);
        pendingRowNodes.delete(id);
        render(config);
        if (noteEl) noteEl.textContent = '已删除账户';
      }, '删除失败');
    }
  });

  listEl?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const pick = event.target.closest('[data-el-proxy-pick]');
    if (!pick) return;
    event.preventDefault();
    const id = pick.dataset.elProxyPick;
    pick.closest('.elevenlabs-account-row')?.querySelector(`input[data-el-proxy-file="${CSS.escape(id)}"]`)?.click();
  });

  listEl?.addEventListener('change', (event) => {
    const fileInput = event.target.closest('input[data-el-proxy-file]');
    if (fileInput) {
      const id = fileInput.dataset.elProxyFile;
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (id && file) void handleRowProxyFile(id, file);
      return;
    }
    const sel = event.target.closest('select[data-el-proxy-select]');
    if (sel) {
      const id = sel.dataset.elProxySelect;
      const pending = id ? pendingRowNodes.get(id) : null;
      if (pending) pending.selectedIndex = Math.max(0, Number(sel.value) || 0);
      return;
    }
    const enableBox = event.target.closest('input[data-el-proxy-enable]');
    if (enableBox) {
      const id = enableBox.dataset.elProxyEnable;
      const enabled = Boolean(enableBox.checked);
      if (!id) return;
      void run(async () => {
        const config = await api(`/api/elevenlabs/accounts/${encodeURIComponent(id)}/proxy`, 'PUT', { enabled });
        render(config);
        if (noteEl) noteEl.textContent = enabled ? '已启用账户 HY2 代理' : '已暂停账户 HY2 代理（已阻止直连）';
      }, '切换代理状态失败');
    }
  });

  listEl?.addEventListener('dragover', (event) => {
    const row = event.target.closest('[data-el-proxy-drop]');
    if (!row) return;
    event.preventDefault();
    row.classList.add('is-dragover');
    const dz = event.target.closest('.elevenlabs-proxy-dropzone');
    if (dz) dz.classList.add('is-dragover');
  });

  listEl?.addEventListener('dragleave', (event) => {
    const dz = event.target.closest('.elevenlabs-proxy-dropzone');
    if (dz && !dz.contains(event.relatedTarget)) dz.classList.remove('is-dragover');
    const row = event.target.closest('[data-el-proxy-drop]');
    if (!row || row.contains(event.relatedTarget)) return;
    row.classList.remove('is-dragover');
  });

  listEl?.addEventListener('drop', (event) => {
    const row = event.target.closest('[data-el-proxy-drop]');
    if (!row) return;
    event.preventDefault();
    row.classList.remove('is-dragover');
    row.querySelector('.elevenlabs-proxy-dropzone')?.classList.remove('is-dragover');
    const id = row.dataset.elProxyDrop;
    const file = event.dataTransfer?.files?.[0];
    if (id && file) void handleRowProxyFile(id, file);
  });

  transfers.set('elevenlabs', config => {
    revision++;
    render(config);
  });
  const initialRevision = revision;
  void api('/api/elevenlabs/accounts').then(config => {
    if (revision === initialRevision) render(config);
  }).catch(() => {});
}

export function bindCloudToolSettings($, enabled = () => true) {
  const transfers = new Map();
  loadComponentStyle(new URL('./cloud-tool-settings.css', import.meta.url));
  insertComponent('general-settings', `<section class="settings-section" id="cloud-providers-section"><h3>云厂商</h3><div class="settings-action"><button id="cloud-import" class="secondary-button small" type="button">导入配置包</button><button id="cloud-export" class="secondary-button small" type="button">导出配置包</button><input id="cloud-file" type="file" accept=".json" hidden></div><p class="settings-note" role="status" id="cloud-transfer-note"></p><div class="cloud-provider-list"><div class="cloud-provider-item" id="compshare-config-section"><div class="cloud-provider-head"><span>优云智算 <span id="compshare-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="compshare-import-btn" class="secondary-button small" type="button">导入</button><button id="compshare-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="compshare-clear-btn" class="secondary-button small hidden" type="button">清除</button></div></div><div class="cloud-provider-bar"><input id="compshare-public-key" autocomplete="off" placeholder="AccessKey ID" /><input id="compshare-private-key" type="password" autocomplete="off" placeholder="AccessKey Secret" /><button id="compshare-save-btn" class="primary-button small" type="button">保存</button></div><input id="compshare-import-file" type="file" accept=".json,.txt,.env" hidden><p id="compshare-note" class="settings-note" role="status"></p></div><div class="cloud-provider-item" id="xiangongyun-config-section"><div class="cloud-provider-head"><span>仙宫云 <span id="xiangongyun-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="xiangongyun-import-btn" class="secondary-button small" type="button">导入</button><button id="xiangongyun-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="xiangongyun-clear-btn" class="secondary-button small hidden" type="button">清除</button></div></div><div class="cloud-provider-bar"><input id="xiangongyun-api-key" type="password" autocomplete="off" placeholder="API Key" /><button id="xiangongyun-save-btn" class="primary-button small" type="button">保存</button></div><input id="xiangongyun-import-file" type="file" accept=".json,.txt,.env" hidden><p id="xiangongyun-note" class="settings-note" role="status"></p></div><div class="cloud-provider-item" id="fish-audio-config-section"><div class="cloud-provider-head"><span>Fish Audio <span id="fish-audio-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="fish-audio-test-btn" class="secondary-button small" type="button">测试</button><button id="fish-audio-import-btn" class="secondary-button small" type="button">导入</button><button id="fish-audio-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="fish-audio-clear-btn" class="secondary-button small hidden" type="button">清除</button></div></div><div class="cloud-provider-bar"><input id="fish-audio-api-key" type="password" autocomplete="off" placeholder="API Key" /><button id="fish-audio-save-btn" class="primary-button small" type="button">保存</button></div><input id="fish-audio-import-file" type="file" accept=".json,.txt,.env" hidden><p id="fish-audio-note" class="settings-note" role="status"></p></div><div class="cloud-provider-item" id="elevenlabs-config-section"><div class="cloud-provider-head"><span>ElevenLabs <span id="elevenlabs-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="elevenlabs-refresh-btn" class="secondary-button small hidden" type="button" title="刷新全部账户额度与到期状态">刷新</button><button id="elevenlabs-import-btn" class="secondary-button small" type="button">导入</button><button id="elevenlabs-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="elevenlabs-clear-btn" class="secondary-button small hidden" type="button">清空</button></div></div><div class="elevenlabs-mode-bar"><div class="elevenlabs-mode-switch" role="radiogroup" aria-label="ElevenLabs 调用方式"><button type="button" role="radio" aria-checked="false" data-el-mode="mcp">MCP</button><button type="button" role="radio" aria-checked="true" class="is-active" data-el-mode="api">API</button></div><div id="elevenlabs-mcp-controls" class="elevenlabs-mcp-controls hidden"><button id="elevenlabs-mcp-create-btn" class="primary-button small" type="button">新建账户</button></div></div><div id="elevenlabs-oauth-box" class="elevenlabs-oauth-box hidden"><div id="elevenlabs-oauth-title" class="elevenlabs-oauth-title">请打开链接完成 ElevenLabs MCP OAuth 授权</div><div class="cloud-provider-bar"><input id="elevenlabs-oauth-url" type="text" readonly aria-label="ElevenLabs OAuth 授权链接" /><a id="elevenlabs-oauth-open" class="primary-button small" href="#" target="_blank" rel="noopener noreferrer">打开授权页</a><button id="elevenlabs-oauth-copy" class="secondary-button small" type="button">复制</button><button id="elevenlabs-oauth-cancel" class="secondary-button small" type="button">取消</button></div></div><div id="elevenlabs-add-bar" class="cloud-provider-bar elevenlabs-add-bar"><input id="elevenlabs-label" autocomplete="off" placeholder="备注名（可选）" /><input id="elevenlabs-api-key" type="password" autocomplete="off" placeholder="API Key (sk_...)" /><input id="elevenlabs-expires-at" type="date" autocomplete="off" aria-label="手动到期日（可选）" title="手动到期日（可选，留空自动读取订阅重置/到期时间）" /><button id="elevenlabs-add-btn" class="primary-button small" type="button">添加</button></div><div id="elevenlabs-api-proxy-bar" class="elevenlabs-api-proxy-bar"></div><div id="elevenlabs-account-list" class="elevenlabs-account-list"></div><input id="elevenlabs-import-file" type="file" accept=".json,.txt,.env" hidden><p id="elevenlabs-note" class="settings-note" role="status"></p></div><div class="cloud-provider-item" id="github-radar-config-section"><div class="cloud-provider-head"><span>趋势雷达 <span id="github-radar-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="github-radar-import-btn" class="secondary-button small" type="button">导入</button><button id="github-radar-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="github-radar-clear-btn" class="secondary-button small hidden" type="button">清除</button></div></div><div class="cloud-provider-bar"><input id="github-radar-base-url" autocomplete="off" placeholder="HTTPS 云端地址（必填）" /><input id="github-radar-server-ip" autocomplete="off" placeholder="服务器 IP（可选）" title="填写 IPv4 后通过 HTTPS 直连，仍校验云端域名证书" /><input id="github-radar-username" autocomplete="off" placeholder="账号" /><input id="github-radar-password" type="password" autocomplete="off" placeholder="密码" /><button id="github-radar-save-btn" class="primary-button small" type="button">保存</button></div><input id="github-radar-import-file" type="file" accept=".json,.txt,.env" hidden><p id="github-radar-note" class="settings-note" role="status"></p></div></div></section>`, 'cloud-tool-settings');
  if (!enabled('compshare')) $('#compshare-config-section')?.remove();
  if (!enabled('xiangongyun')) $('#xiangongyun-config-section')?.remove();
  if (!enabled('fish-audio')) $('#fish-audio-config-section')?.remove();
  if (!enabled('elevenlabs')) $('#elevenlabs-config-section')?.remove();
  if (!enabled('github-radar')) $('#github-radar-config-section')?.remove();
  if (enabled('featurize')) bindFeaturizeSettings($);
  if (!$('#cloud-providers-section .cloud-provider-item')) $('#cloud-providers-section')?.remove();
  if (enabled('compshare')) bindToolSettings($, transfers, {
    id: 'compshare',
    fields: { publicKey: 'public-key', privateKey: 'private-key' },
    required: '请填写 AccessKey ID 和 AccessKey Secret',
    label: config => config.publicKeyMasked || config.currentProfile || 'default',
  });
  if (enabled('xiangongyun')) bindToolSettings($, transfers, {
    id: 'xiangongyun',
    fields: { apiKey: 'api-key' },
    required: '请填写仙宫云 API Key',
    label: config => config.apiKeyMasked || 'API Key',
  });
  if (enabled('fish-audio')) {
    bindToolSettings($, transfers, {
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
  if (enabled('elevenlabs')) bindElevenLabsSettings($, transfers);
  if (enabled('github-radar')) bindToolSettings($, transfers, {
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
  bindCloudTransfer($, transfers);
}

function bindCloudTransfer($, transfers) {
  const save = $('#cloud-export');
  const load = $('#cloud-import');
  const file = $('#cloud-file');
  const note = $('#cloud-transfer-note');
  if (!save || !transfers.size) {
    save?.parentElement.remove();
    return;
  }
  async function run(operation) {
    save.disabled = load.disabled = true;
    note.textContent = '处理中…';
    try {
      note.textContent = await operation();
    } catch (error) {
      note.textContent = error.message;
    } finally {
      save.disabled = load.disabled = false;
    }
  }
  save.addEventListener('click', () => run(async () => {
    const ids = [];
    for (const id of transfers.keys()) {
      const config = await api(id === 'elevenlabs' ? '/api/elevenlabs/accounts' : `/api/tools/${id}-config`);
      if (config.configured || config.totalCount) ids.push(id);
    }
    if (!ids.length) return '没有可导出的云配置';
    if (!window.confirm(`导出 ${ids.join('、')}？文件含明文密钥、密码、令牌和代理配置，仅限可信设备使用，导入后请删除。`)) return '已取消';
    const providers = {};
    for (const id of ids) providers[id] = await api(`/api/tools/${id}-config/export`);
    downloadJson('fox-cloud.json', { format: 'fox-cloud-v1', providers });
    return '在另一台电脑的「云厂商 → 导入配置包」选择 fox-cloud.json';
  }));
  load.addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    const selected = file.files?.[0];
    file.value = '';
    if (!selected) return;
    void run(async () => {
      const providers = readCloudBundle(await selected.text());
      const ids = Object.keys(providers).filter(id => transfers.has(id));
      if (!ids.length) return '请先启用配置包对应的组件';
      if (!window.confirm(`导入 ${ids.join('、')}？ElevenLabs 合并账户并更新模式，其他厂商覆盖现有配置。仅导入可信来源的文件。`)) return '已取消';
      const results = [];
      for (const [id, payload] of Object.entries(providers)) {
        if (!transfers.has(id)) {
          results.push(`${id} 未启用，已跳过`);
          continue;
        }
        try {
          const config = await api(`/api/tools/${id}-config/import`, 'POST', { text: JSON.stringify(payload) });
          transfers.get(id)(config);
          results.push(`${id} 已导入`);
        } catch (error) {
          results.push(`${id} 导入失败：${error.message}`);
        }
      }
      return results.join(' · ');
    });
  });
}
