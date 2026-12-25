import { fileDropButton } from '../../ui/settings.js';
import { api } from '../../core/api.js';
import { downloadJson } from '../../ui/dom.js';
import { switchSettled } from '../../ui/motion.js';
import { loadComponentStyle } from '../../ui/component-slots.js';
import { bindProviderConfig, configHeader } from './provider-config.js';
import { extractHy2ProxyNodes } from '../../../shared/policies/proxy-config.js';

export function mcpAccountConfig(config, id) {
  const account = config.accounts.find(item => item.id === id);
  if (!account?.oauth?.refresh_token && !account?.oauth?.access_token) {
    throw new Error('账户授权已变更，请重新授权后导出');
  }
  const { label, oauth, proxy, enabled, expires_at } = account;
  return {
    mode: 'mcp',
    mcp_url: config.mcp_url,
    mcp_client_id: config.mcp_client_id || '',
    accounts: [{ id, label, oauth, proxy, enabled, expires_at }],
  };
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

function proxySelect(pending) {
  const select = document.createElement('select');
  select.setAttribute('aria-label', '选择 HY2 代理节点');
  pending.nodes.forEach((node, index) => select.add(new Option(node.name, String(index))));
  select.selectedIndex = pending.selectedIndex;
  select.onchange = () => { pending.selectedIndex = select.selectedIndex; };
  return select;
}

function proxyFileInput() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.hidden = true;
  return input;
}

// Account pool, MCP sign-in and per-account proxies.
export function mount({ id, $, section }) {
  loadComponentStyle(new URL('./elevenlabs-settings.css', import.meta.url));
  section.innerHTML = `
    ${configHeader(id, 'ElevenLabs', '<button id="elevenlabs-refresh-btn" class="secondary-button small hidden" type="button" title="刷新全部账户额度与到期状态">刷新</button>')}
    <div class="elevenlabs-mode-bar">
      <div class="segmented-control" role="radiogroup" aria-label="ElevenLabs 调用方式">
        <button type="button" role="radio" aria-checked="false" data-el-mode="mcp">MCP</button>
        <button type="button" role="radio" aria-checked="true" data-el-mode="api">API</button>
      </div>
      <div id="elevenlabs-mcp-controls" class="settings-action hidden">
        <button id="elevenlabs-mcp-create-btn" class="primary-button small" type="button">新建账户</button>
      </div>
    </div>
    <div id="elevenlabs-oauth-box" class="settings-panel hidden">
      <div id="elevenlabs-oauth-title" class="elevenlabs-oauth-title">请打开链接完成该账户的 MCP OAuth 授权</div>
      <div class="settings-form-row">
        <input id="elevenlabs-oauth-url" type="text" readonly aria-label="ElevenLabs OAuth 授权链接" />
        <a id="elevenlabs-oauth-open" class="primary-button small" href="#" target="_blank" rel="noopener noreferrer">打开授权页</a>
        <button id="elevenlabs-oauth-copy" class="secondary-button small" type="button">复制</button>
        <button id="elevenlabs-oauth-cancel" class="secondary-button small" type="button">取消</button>
      </div>
    </div>
    <div id="elevenlabs-add-bar" class="settings-form-row elevenlabs-add-bar">
      <input id="elevenlabs-label" autocomplete="off" aria-label="备注（可选）" placeholder="备注（可选）" />
      <input id="elevenlabs-api-key" type="password" autocomplete="off" aria-label="API Key" placeholder="API Key" />
      <input id="elevenlabs-expires-at" type="date" autocomplete="off" aria-label="手动到期日（可选）" title="手动到期日（可选，留空自动读取订阅重置/到期时间）" />
      <button id="elevenlabs-add-btn" class="primary-button small" type="button">添加</button>
    </div>
    <div id="elevenlabs-api-proxy-bar" class="elevenlabs-api-proxy-bar"></div>
    <div id="elevenlabs-account-list" class="elevenlabs-account-list"></div>
    <p id="elevenlabs-note" class="settings-note" role="status"></p>`;
  const statusEl = $('#elevenlabs-status');
  const listEl = $('#elevenlabs-account-list');
  const modeButtons = Array.from(section.querySelectorAll('button[data-el-mode]'));
  const mcpControls = $('#elevenlabs-mcp-controls');
  const mcpCreateBtn = $('#elevenlabs-mcp-create-btn');
  const oauthBox = $('#elevenlabs-oauth-box');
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
  const exportBtn = $('#elevenlabs-export-btn');
  const clearBtn = $('#elevenlabs-clear-btn');
  let currentConfig = null;
  let activeOAuthJobId = null;
  let oauthPollTimer = null;
  const expandedProxies = new Set();
  const pendingRowNodes = new Map();
  let pendingApiProxy = null;

  const { run, say, transfer } = bindProviderConfig({
    id, $, render, setBusy,
    status: '/api/elevenlabs/accounts',
    importNotice: 'ElevenLabs 合并账户并更新模式',
    async afterImport(imported, say) {
      say(`已导入 ${imported.importedCount || 0} 个账户，正在自省额度…`);
      const refreshed = await api('/api/elevenlabs/refresh', 'POST', {}, { timeout: 30000, retry: false });
      render(refreshed);
      say(`已导入并完成自省：${refreshed.usableCount}/${refreshed.totalCount} 个账户可用`);
    },
  });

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
    for (const btn of [addBtn, refreshBtn, mcpCreateBtn, ...modeButtons]) {
      if (btn) btn.disabled = next;
    }
    listEl?.querySelectorAll('button, input[type="checkbox"], select').forEach(el => { el.disabled = next; });
    apiProxyBar?.querySelectorAll('button, select').forEach(el => { el.disabled = next; });
  }

  function renderApiProxyBar() {
    if (!apiProxyBar) return;
    apiProxyBar.replaceChildren();
    const fileInput = proxyFileInput();
    fileInput.dataset.elApiProxyFile = '1';

    if (pendingApiProxy && pendingApiProxy.nodes.length > 0) {
      const chip = document.createElement('div');
      chip.className = 'settings-panel is-row';
      const info = document.createElement('div');
      info.className = 'elevenlabs-proxy-chip-info';
      const tag = document.createElement('span');
      tag.className = 'status-badge ok';
      tag.textContent = 'HY2';
      info.append(tag);

      if (pendingApiProxy.nodes.length === 1) {
        const nameEl = document.createElement('span');
        nameEl.className = 'elevenlabs-proxy-chip-label';
        nameEl.textContent = pendingApiProxy.nodes[0].name;
        nameEl.title = pendingApiProxy.nodes[0].name;
        info.append(nameEl);
      } else {
        info.append(proxySelect(pendingApiProxy));
      }

      const clearProxyBtn = document.createElement('button');
      clearProxyBtn.type = 'button';
      clearProxyBtn.className = 'secondary-button small';
      clearProxyBtn.textContent = '清除';
      clearProxyBtn.dataset.elApiProxyClear = '1';
      chip.append(info, clearProxyBtn);
      apiProxyBar.append(chip, fileInput);
      return;
    }

    const dz = fileDropButton('拖入 HY2 JSON 代理（可选），或点击选择', '.json');
    dz.dataset.elApiProxyDrop = '1';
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
      row.className = 'elevenlabs-account-row file-drop-target';
      row.dataset.elProxyDrop = acc.id;
      if (!acc.usable) row.classList.add('is-inactive');

      const head = document.createElement('div');
      head.className = 'elevenlabs-account-head';

      const main = document.createElement('div');
      main.className = 'elevenlabs-account-main';

      const top = document.createElement('div');
      top.className = 'elevenlabs-account-top';

      const badge = document.createElement('span');
      badge.className = 'status-badge';
      if (acc.priorityRank === 1) {
        badge.classList.add('ok');
        badge.textContent = '#1 优先';
      } else if (acc.priorityRank) {
        badge.textContent = `#${acc.priorityRank}`;
      } else if (acc.state === 'expired' || acc.state === 'invalid') {
        badge.classList.add('danger');
        badge.textContent = acc.statusText;
      } else if (acc.state === 'proxy_disabled' || acc.state === 'exhausted' || acc.state === 'insufficient' || acc.state === 'missing_oauth' || acc.state === 'missing_api_key') {
        badge.classList.add('warn');
        badge.textContent = acc.statusText;
      } else {
        badge.textContent = acc.statusText;
      }
      top.append(badge);

      const title = document.createElement('strong');
      title.className = 'elevenlabs-account-label';
      title.textContent = acc.label || '未命名账户';
      top.append(title);

      if (proxy.configured && acc.state !== 'proxy_disabled') {
        const proxyTag = document.createElement('span');
        proxyTag.className = `status-badge ${proxy.enabled ? 'ok' : 'warn'}`;
        proxyTag.textContent = proxy.enabled ? 'HY2' : '代理已停';
        const endpoint = proxy.server ? `${proxy.server}:${proxy.serverPort}` : '';
        proxyTag.title = endpoint && !proxy.label.includes(proxy.server)
          ? `HY2 代理：${proxy.label} (${endpoint})`
          : `HY2 代理：${proxy.label || endpoint}`;
        top.append(proxyTag);
      }

      if (acc.oauth?.invalid) {
        const mcpTag = document.createElement('span');
        mcpTag.className = 'status-badge danger';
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
        tier.className = 'status-badge';
        tier.textContent = formatTierLabel(acc.quota.tier);
        top.append(tier);
      }
      main.append(top);

      const meta = document.createElement('div');
      meta.className = 'elevenlabs-account-meta';
      let metaText;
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
          cur.className = 'settings-panel is-row';
          const curMeta = document.createElement('div');
          curMeta.className = 'elevenlabs-proxy-chip-info';
          const curTag = document.createElement('span');
          curTag.className = `status-badge ${proxy.enabled ? 'ok' : 'warn'}`;
          curTag.textContent = 'HY2';
          const curLabel = document.createElement('span');
          curLabel.className = 'elevenlabs-proxy-chip-label';
          const ep = proxy.server ? `${proxy.server}:${proxy.serverPort}` : '';
          curLabel.textContent = ep && !proxy.label.includes(proxy.server) ? `${proxy.label} (${ep})` : (proxy.label || ep);
          curLabel.title = '通过 sing-box 运行，代理暂停或失败时自动阻止直连';
          curMeta.append(curTag, curLabel);

          const curCtrls = document.createElement('div');
          curCtrls.className = 'ui-row';
          const toggleLabel = document.createElement('label');
          toggleLabel.className = 'checkbox-label';
          const toggleInput = document.createElement('input');
          toggleInput.type = 'checkbox';
          toggleInput.setAttribute('role', 'switch');
          toggleInput.checked = proxy.enabled !== false;
          toggleInput.dataset.elProxyEnable = acc.id;
          toggleLabel.append(toggleInput, document.createTextNode('启用'));

          const clearProxyBtn = document.createElement('button');
          clearProxyBtn.type = 'button';
          clearProxyBtn.className = 'secondary-button small';
          clearProxyBtn.textContent = '清除';
          clearProxyBtn.title = '清除代理后该账户将改为直连';
          clearProxyBtn.dataset.elAction = 'proxy-clear';
          clearProxyBtn.dataset.id = acc.id;

          curCtrls.append(toggleLabel, clearProxyBtn);
          cur.append(curMeta, curCtrls);
          panel.append(cur);
        }

        const dz = fileDropButton(proxy.configured ? '拖入 HY2 JSON 替换代理，或点击选择' : '拖入 HY2 JSON 文件挂载代理，或点击选择', '.json');
        dz.dataset.elProxyPick = acc.id;
        const fileInput = proxyFileInput();
        fileInput.dataset.elProxyFile = acc.id;

        panel.append(dz, fileInput);

        const pending = pendingRowNodes.get(acc.id);
        if (pending && pending.nodes.length > 1) {
          const picker = document.createElement('div');
          picker.className = 'settings-form-row';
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
          picker.append(proxySelect(pending), saveNodeBtn, cancelNodeBtn);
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
      say(`正在校验并挂载 HY2 代理「${node.label}」…`);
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
      say(config.mode === 'mcp' && updatedAcc && !updatedAcc.hasOAuth
          ? `已通过 sing-box 校验并挂载 HY2 代理「${node.label}」，请点击「授权」同步账户信息`
          : `已通过 sing-box 校验并挂载 HY2 代理「${node.label}」`);
    }, '挂载 HY2 代理失败');
  }

  async function readProxyFile(file) {
    try {
      if (file.size > 900000) throw new Error('HY2 JSON 文件过大');
      return extractHy2ProxyNodes(await file.text());
    } catch (error) {
      say(error.message || '仅支持导入 HY2 JSON 配置文件', true);
    }
  }

  async function handleRowProxyFile(id, file) {
    const nodes = await readProxyFile(file);
    if (!nodes || !currentConfig?.accounts.some(account => account.id === id)) return;
    if (nodes.length === 1) {
      await saveRowProxyNode(id, nodes[0]);
      return;
    }
    pendingRowNodes.set(id, { nodes, selectedIndex: 0 });
    expandedProxies.add(id);
    if (currentConfig) render(currentConfig);
    say(`检测到 ${nodes.length} 个 HY2 节点，请选择节点并点击「保存节点」`);
  }

  async function handleApiProxyFile(file) {
    if (!file) return;
    const nodes = await readProxyFile(file);
    if (!nodes) return;
    pendingApiProxy = { nodes, selectedIndex: 0 };
    renderApiProxyBar();
    say(nodes.length > 1
      ? `已载入 ${nodes.length} 个 HY2 节点，添加 API Key 时将挂载所选节点`
      : `已载入 HY2 代理「${nodes[0].label}」，填写 API Key 后点「添加」即可生效`);
  }

  async function startOAuthFlow(accountId) {
    await run(async () => {
      if (activeOAuthJobId) {
        await api(`/api/elevenlabs/oauth/jobs/${encodeURIComponent(activeOAuthJobId)}/cancel`, 'POST', {}).catch(() => {});
        hideOAuthBox();
      }
      say('正在准备 ElevenLabs MCP OAuth 授权链接…');
      const job = await api('/api/elevenlabs/oauth/start', 'POST', { accountId }, { timeout: 15000, retry: false });

      activeOAuthJobId = job.jobId;
      if (oauthUrlInput) oauthUrlInput.value = job.authUrl || '';
      if (oauthOpenLink) oauthOpenLink.href = job.authUrl || '#';
      oauthBox?.classList.remove('hidden');
      say('等待浏览器完成 ElevenLabs OAuth 授权…');

      const active = () => activeOAuthJobId === job.jobId;
      const poll = async () => {
        if (!active()) return;
        try {
          const state = await api(`/api/elevenlabs/oauth/jobs/${encodeURIComponent(job.jobId)}`, 'GET', undefined, { timeout: 10000, retry: false });
          // Cancelled or replaced while the request was in flight.
          if (!active()) return;
          if (state.status === 'pending') {
            oauthPollTimer = setTimeout(() => void poll(), 1500);
            return;
          }
          if (state.status === 'completed') {
            const config = state.config || await api('/api/elevenlabs/accounts');
            if (!active()) return;
            hideOAuthBox();
            render(config);
            say('ElevenLabs MCP OAuth 授权成功并已完成额度自省');
          } else {
            hideOAuthBox();
            say(state.error || 'OAuth 授权未完成', true);
          }
        } catch (error) {
          if (!active()) return;
          // Jobs live in the backend process: after a restart this one never comes back.
          if (error.status === 404) {
            hideOAuthBox();
            say('授权任务已失效，请重新发起授权', true);
            return;
          }
          oauthPollTimer = setTimeout(() => void poll(), 2000);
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
        say(nextMode === 'mcp'
            ? '已切换为 MCP 模式，将按到期最早优先使用已授权 MCP 的账户'
            : '已切换为 API 直连模式，将按到期最早优先使用已配置 API Key 的账户');
      }, '切换模式失败');
    });
  }

  mcpCreateBtn?.addEventListener('click', () => {
    void run(async () => {
      const config = await api('/api/elevenlabs/accounts', 'POST', { shell: true }, { timeout: 15000, retry: false });
      if (config.accountId) expandedProxies.add(config.accountId);
      render(config);
      say('已新建账户，请拖入 HY2 JSON 代理后再点击「授权」同步账户信息');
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
  apiProxyBar?.addEventListener('change', (event) => {
    const fileInput = event.target.closest('input[data-el-api-proxy-file]');
    if (fileInput) {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      void handleApiProxyFile(file);
      return;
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
      say('授权链接已复制到剪贴板');
    } catch {
      oauthUrlInput?.select();
      say('请手动复制输入框中的授权链接');
    }
  });

  oauthCancelBtn?.addEventListener('click', () => {
    const jobId = activeOAuthJobId;
    hideOAuthBox();
    if (jobId) {
      void api(`/api/elevenlabs/oauth/jobs/${encodeURIComponent(jobId)}/cancel`, 'POST', {}).catch(() => {});
    }
    say('已取消 ElevenLabs MCP 授权');
  });

  addBtn?.addEventListener('click', () => {
    const apiKey = keyInput?.value.trim() || '';
    if (!apiKey) {
      say('请填写 ElevenLabs API Key', true);
      return;
    }
    const label = labelInput?.value.trim() || '';
    const expiresAt = expiresInput?.value.trim() || '';
    const pickedProxy = pendingApiProxy?.nodes[pendingApiProxy.selectedIndex];
    void run(async () => {
      say(pickedProxy
          ? `正在校验 HY2 代理「${pickedProxy.label}」并自省额度…`
          : '正在保存并自省额度与到期时间…');
      const config = await api('/api/elevenlabs/accounts', 'POST', {
        label,
        apiKey,
        expiresAt: expiresAt || undefined,
        ...(pickedProxy ? { proxy: { label: pickedProxy.label, outbound: pickedProxy.outbound, enabled: true } } : {}),
      }, { timeout: 30000, retry: false });
      if (pendingApiProxy?.nodes[pendingApiProxy.selectedIndex] === pickedProxy) pendingApiProxy = null;
      render(config);
      if (labelInput.value.trim() === label) labelInput.value = '';
      if (keyInput.value.trim() === apiKey) keyInput.value = '';
      if (expiresInput.value === expiresAt) expiresInput.value = '';
      const added = config.accounts?.find(acc => acc.id === config.accountId);
      if (added?.expiredReason) {
        say(`已保存「${added.label}」，自省提示：${added.expiredReason}`);
      } else if (added?.quota?.error) {
        say(`已保存「${added.label}」，自省提示：${added.quota.error}`);
      } else if (added?.state === 'missing_oauth') {
        say(`已保存「${added.label}」并完成额度自省，当前为 MCP 模式，请先挂载代理再点「授权」`);
      } else if (added?.priorityRank) {
        say(`已添加「${added.label}」并完成自省，当前优先级 #${added.priorityRank}（按到期最早优先）`);
      } else {
        say(`已写入 ${config.configPath}`);
      }
    }, '添加失败');
  });

  refreshBtn?.addEventListener('click', () => {
    void run(async () => {
      say('正在刷新全部账户额度与过期状态…');
      const config = await api('/api/elevenlabs/refresh', 'POST', {}, { timeout: 30000, retry: false });
      render(config);
      say(`已完成自省：${config.usableCount}/${config.totalCount} 个账户可用`);
    }, '刷新失败');
  });

  clearBtn?.addEventListener('click', () => {
    void run(async () => {
      hideOAuthBox();
      const config = await api('/api/tools/elevenlabs-config', 'DELETE');
      render(config);
      say('已清除 ElevenLabs 账户配置');
    }, '清除失败');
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
        say('已清除该账户 HY2 代理（已改为直连）');
      }, '清除代理失败');
    } else if (action === 'export-mcp') {
      if (!window.confirm('文件含此账户的明文 OAuth 令牌和代理凭据。请仅传给可信设备，导入后删除。继续导出？')) return;
      void run(async () => {
        const payload = await api('/api/tools/elevenlabs-config/export');
        downloadJson('elevenlabs-mcp.json', mcpAccountConfig(payload, id));
        say('在另一台电脑的「第三方服务 → ElevenLabs → 导入」选择此文件。授权失效时请重新授权。');
      }, '导出 MCP 失败');
    } else if (action === 'oauth') {
      void startOAuthFlow(id);
    } else if (action === 'toggle') {
      const nextEnabled = btn.dataset.enabled !== '1';
      void run(async () => {
        const config = await api(`/api/elevenlabs/accounts/${encodeURIComponent(id)}`, 'PATCH', { enabled: nextEnabled });
        render(config);
        say(nextEnabled ? '已启用账户并重排优先级' : '已停用账户并重排优先级');
      }, '切换失败');
    } else if (action === 'delete') {
      void run(async () => {
        const config = await api(`/api/elevenlabs/accounts/${encodeURIComponent(id)}`, 'DELETE');
        expandedProxies.delete(id);
        pendingRowNodes.delete(id);
        render(config);
        say('已删除账户');
      }, '删除失败');
    }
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
    const enableBox = event.target.closest('input[data-el-proxy-enable]');
    if (enableBox) {
      const id = enableBox.dataset.elProxyEnable;
      const enabled = Boolean(enableBox.checked);
      if (!id) return;
      void run(async () => {
        const config = await api(`/api/elevenlabs/accounts/${encodeURIComponent(id)}/proxy`, 'PUT', { enabled });
        await switchSettled(enableBox);
        render(config);
        say(enabled ? '已启用账户 HY2 代理' : '已暂停账户 HY2 代理（已阻止直连）');
      }, '切换代理状态失败');
    }
  });

  listEl?.addEventListener('dragover', (event) => {
    const row = event.target.closest('[data-el-proxy-drop]');
    if (!row) return;
    event.preventDefault();
    row.classList.add('is-dragover');
    const dz = event.target.closest('.file-dropzone');
    if (dz) dz.classList.add('is-dragover');
  });

  listEl?.addEventListener('dragleave', (event) => {
    const dz = event.target.closest('.file-dropzone');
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
    row.querySelector('.file-dropzone')?.classList.remove('is-dragover');
    const id = row.dataset.elProxyDrop;
    const file = event.dataTransfer?.files?.[0];
    if (id && file) void handleRowProxyFile(id, file);
  });

  return transfer;
}
