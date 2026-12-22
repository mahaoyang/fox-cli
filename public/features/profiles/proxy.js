import { parseProxy, normalizeProxyInput } from '../../../shared/policies/proxy-config.js';
import { $, esc, toast } from '../../ui/dom.js';
import { createViewScope } from '../../core/view-scope.js';
import { api } from '../../core/api.js';

export function initProxy({ selected, render }) {
  const proxyExitCache = new Map();
  function renderProxyExit(entry, item) {
    const element = $('#proxy-exit');
    const connected = item.status === 'running' && !item.simulation && (!item.proxyConfigured || item.proxyEnabled !== false);
    const status = connected ? 'available' : entry.status;
    element.textContent = connected && entry.status === 'unavailable' ? '已连接 · 出口信息暂不可用' : entry.text;
    if (/^[A-Z]{2}$/.test(entry.countryCode || '')) {
      const flag = document.createElement('img');
      flag.className = 'proxy-country-flag';
      flag.src = `/flags/${entry.countryCode.toLowerCase()}.svg`;
      flag.alt = entry.countryCode;
      flag.width = 16; flag.height = 12;
      flag.onerror = () => flag.remove();
      element.append(flag);
    }
    element.dataset.status = status;
    element.title = connected ? '当前连接正常，点击刷新出口信息' : status === 'available' ? '上次检测出口可用，点击重新检测' : status === 'unavailable' ? '出口不可用，点击重试' : '正在检测出口';
  }
  async function refreshProxyExit(item, force = false) {
    const key = `${item.id}:${item.proxyConfigured}:${item.proxyEnabled}`;
    let entry = proxyExitCache.get(key);
    // Keep successful results; retry failed lookups after a one-minute cooldown.
    if (entry && (entry.status === 'checking' || (!force && (entry.status === 'available' || Date.now() - entry.at < 60000)))) { renderProxyExit(entry, item); return; }
    entry = { at: Date.now(), text: '检测出口中…', status: 'checking' }; proxyExitCache.set(key, entry);
    renderProxyExit(entry, item);
    try { const result = await api(`/api/instances/${item.id}/proxy-exit`); entry.text = `${result.ip} · ${result.location || '归属地未知'}`; entry.countryCode = result.countryCode; entry.status = 'available'; }
    catch (e) { entry.text = `${e.message} · 点击重试`; entry.status = 'unavailable'; }
    entry.at = Date.now();
    if (selected()?.id === item.id && proxyExitCache.get(key) === entry) renderProxyExit(entry, selected());
  }
  $('#proxy-exit').onclick = () => { if (selected()) refreshProxyExit(selected(), true); };
  const modalScope = createViewScope(() => selected()?.id);
  const modal = $('#proxy-modal');
  const saveButton = $('#proxy-save');
  const removeButton = $('#proxy-remove');
  function closeProxy() {
    modalScope.invalidate();
    modal.classList.add('hidden');
    saveButton.disabled = removeButton.disabled = false;
    saveButton.textContent = '保存';
  }
  function showError(error) {
    $('#proxy-error').textContent = error.message;
    $('#proxy-error').classList.remove('hidden');
  }
  async function importProxyJson(readContent) {
    const item = selected();
    if (!item || modal.classList.contains('hidden')) return;
    const current = modalScope.latest('import');
    try {
      const content = await readContent();
      if (!current() || content == null) return;
      const result = await api(`/api/instances/${item.id}/proxy-import`, 'POST', { content });
      if (!current()) return;
      const select = $('#proxy-nodes');
      let defaultChosen = false;
      select.innerHTML = result.nodes.map(n => { const isDefault = n.default && !defaultChosen; if (isDefault) defaultChosen = true; return `<option value="${esc(n.value)}"${isDefault ? ' selected' : ''}>${esc(n.name)}</option>`; }).join('');
      select.classList.toggle('hidden', result.nodes.length < 2);
      $('#proxy-uri').value = select.value;
    } catch (error) { if (current()) showError(error); }
  }
  $('#proxy-nodes').onchange = () => { $('#proxy-uri').value = $('#proxy-nodes').value; };
  function readProxyFile(file) {
    return importProxyJson(() => {
      if (!file) return null;
      if (file.size > 900000) throw new Error('JSON 文件过大');
      return file.text();
    });
  }
  $('#proxy-file-open').onclick = () => $('#proxy-file').click();
  $('#proxy-file').onchange = e => { const file = e.target.files[0]; e.target.value = ''; void readProxyFile(file); };
  $('#proxy-drop').ondragover = e => { e.preventDefault(); $('#proxy-drop').classList.add('is-dragging'); };
  $('#proxy-drop').ondragleave = e => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.classList.remove('is-dragging'); };
  $('#proxy-drop').ondrop = e => { e.preventDefault(); e.currentTarget.classList.remove('is-dragging'); void readProxyFile(e.dataTransfer.files[0]); };
  $('#proxy-uri').onpaste = e => { const content = e.clipboardData.getData('text').trim(); if (content.startsWith('{') || content.startsWith('[')) { e.preventDefault(); void importProxyJson(() => content); } };

  $('#proxy-settings').onclick = () => {
    const item = selected();
    if (!item) return;
    closeProxy();
    modal.classList.remove('hidden');
    $('#proxy-uri').value = '';
    $('#proxy-nodes').innerHTML = '';
    $('#proxy-nodes').classList.add('hidden');
    $('#proxy-uri').placeholder = item.proxyConfigured ? '留空保留，填写替换' : 'hy2://… 或 ss://…';
    $('#proxy-enabled').checked = item.proxyEnabled !== false;
    $('#proxy-error').classList.add('hidden');
  };
  $('#proxy-close').onclick = closeProxy;
  async function updateProxy(remove) {
    const item = selected();
    if (!item || saveButton.disabled || modal.classList.contains('hidden')) return;
    const current = modalScope.capture();
    saveButton.disabled = removeButton.disabled = true;
    saveButton.textContent = '校验中…';
    try {
      const data = remove ? { proxyUri: '' } : { proxyEnabled: $('#proxy-enabled').checked };
      const uri = $('#proxy-uri').value.trim();
      if (!remove && uri) data.proxyUri = JSON.stringify(parseProxy(normalizeProxyInput(uri)));
      const result = await api(`/api/instances/${item.id}`, 'PATCH', data);
      Object.assign(item, result.instance);
      proxyExitCache.clear();
      if (!current()) return;
      closeProxy();
      render();
      if (!remove) toast('已保存，请重新连接');
    } catch (error) { if (current()) showError(error); }
    finally {
      if (current()) {
        saveButton.disabled = removeButton.disabled = false;
        saveButton.textContent = '保存';
      }
    }
  }
  saveButton.onclick = () => updateProxy(false);
  removeButton.onclick = () => updateProxy(true);

  return { refreshProxyExit, closeProxy };
}
