import { api } from '../../core/api.js';
import { confirmAction, esc } from '../../ui/dom.js';
import { extractChannelProxyNodes, parseChannelProxy } from '../../../shared/policies/proxy-config.js';

export function proxyForm(id, proxy) {
  return `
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
  `;
}

export function createChannelProxy({ listEl, render, refreshStatus, toast }) {
  const expandedProxies = new Set();  // channelId

  async function handle(btn, id, action) {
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
    }
  }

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

  async function importFile(box, file) {
    if (!file) return;
    try {
      if (file.size > 900000) throw new Error('JSON 文件过大');
      applyChannelProxyJson(box, await file.text());
    } catch (error) {
      toast(error);
    }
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
    await importFile(box, e.dataTransfer?.files?.[0]);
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
      return importFile(fileInput.closest('[data-proxy-drop]'), file);
    }
    const nodeSelect = e.target.closest?.('select[data-proxy-nodes]');
    if (nodeSelect) {
      const box = nodeSelect.closest('[data-proxy-drop]');
      const id = box?.dataset?.proxyDrop;
      const textarea = id ? box.querySelector(`textarea[data-proxy-uri="${CSS.escape(id)}"]`) : null;
      if (textarea) textarea.value = nodeSelect.value;
    }
  });

  return {
    handle, isOpen: id => expandedProxies.has(id),
    open: id => expandedProxies.add(id), close: id => expandedProxies.delete(id),
  };
}
