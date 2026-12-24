import { captureNotificationScope, notificationIsCurrent } from '../../core/notifications.js';
import { api } from '../../core/api.js';
import { $, esc, confirmAction, toast, dismissModal } from '../../ui/dom.js';
import { setClipboardAttachments } from './prompt-clipboard.js';

const size = bytes => bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
export function initAttachmentLibrary({ sessionId, legacyFiles }) {
  let pending, generation = 0, opening = false;
  async function refresh() {
    const request = ++generation;
    const { files } = await api('/api/attachments');
    if (request === generation) setClipboardAttachments(files, sessionId, legacyFiles);
    return files;
  }
  function refreshClipboard() {
    if (pending) return pending;
    const request = ++generation;
    pending = api('/api/attachments?references=0').then(result => {
      if (request === generation) setClipboardAttachments(result.files, sessionId, legacyFiles);
    }).finally(() => { pending = null; });
    return pending;
  }
  setClipboardAttachments([], sessionId, legacyFiles);
  void refreshClipboard().catch(error => toast(error));
  window.addEventListener('focus', () => { void refreshClipboard().catch(() => {}); });
  $('#attachment-library-open').onclick = async () => {
    if (opening || $('#attachment-library-modal')) return;
    const scope = captureNotificationScope();
    opening = true;
    let files, preview, deleting = false;
    try { files = await refresh(); } catch (error) { return toast(error); }
    finally { opening = false; }
    if (!notificationIsCurrent(scope)) return;
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.id = 'attachment-library-modal';
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', '附件管理');
    modal.innerHTML = `<div class="modal-backdrop"></div><div class="modal-card" style="width:min(960px,95vw);max-width:960px"><div class="modal-head"><h2>附件管理</h2><button class="secondary-button" data-close>关闭</button></div><div class="modal-content"><p class="settings-note">删除会话或账号不会删除附件。没有内部引用的附件，也可能还在别处使用。</p><input data-search placeholder="搜索文件名或路径" aria-label="搜索附件"><label class="checkbox-label"><input type="checkbox" data-unused>仅显示无内部引用</label><p data-total class="settings-note"></p><div data-list style="max-height:55vh;overflow:auto"></div><div data-preview></div></div><div class="modal-footer"><button class="secondary-button" data-all>选择当前结果</button><button class="danger-button" data-delete disabled>删除所选</button></div></div>`;
    document.body.append(modal);
    const previous = document.activeElement, selected = new Set();
    const query = selector => modal.querySelector(selector);
    const visible = () => files.filter(file => (!query('[data-unused]').checked || !file.references.length) && `${file.name} ${file.path}`.toLowerCase().includes(query('[data-search]').value.toLowerCase()));
    function render() {
      const rows = visible();
      query('[data-total]').textContent = `${rows.length} 个附件 · ${size(rows.reduce((sum, file) => sum + file.size, 0))} · 已选 ${selected.size} 个`;
      query('[data-delete]').disabled = deleting || !selected.size;
      query('[data-list]').innerHTML = rows.map(file => `<section class="settings-section"><label class="checkbox-label"><input type="checkbox" data-pick="${esc(file.path)}" ${selected.has(file.path) ? 'checked' : ''}><b>${esc(file.name)}</b> · ${size(file.size)}</label><p class="settings-note">${esc(file.createdAt)} · 来源 ${esc(file.sourceSessionId)}<br>${esc(file.path)}<br>${file.references.length ? `引用：${file.references.map(ref => esc(ref.title)).join('、')}` : '无内部引用（外部引用未知）'}</p><button class="secondary-button small" data-preview-file="${esc(file.path)}">预览</button> <button class="secondary-button small" data-copy="${esc(file.path)}">复制路径</button> <button class="secondary-button small" data-open="${esc(file.path)}">打开所在目录</button></section>`).join('') || '<p>没有匹配的附件</p>';
    }
    const close = () => {
      preview?.abort();
      document.removeEventListener('keydown', keydown, true);
      dismissModal(modal);
      previous?.focus();
    };
    const keydown = event => {
      if (document.querySelector('.app-confirm:not(.hidden)')) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); }
      if (event.key === 'Tab') {
        const nodes = [...modal.querySelectorAll('button:not(:disabled),input')];
        const first = nodes[0], last = nodes.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', keydown, true);
    query('[data-close]').onclick = close; query('.modal-backdrop').onclick = close;
    query('[data-search]').oninput = render; query('[data-unused]').onchange = render;
    modal.addEventListener('change', event => {
      if (event.target.dataset.pick) { if (event.target.checked) selected.add(event.target.dataset.pick); else selected.delete(event.target.dataset.pick); render(); }
    });
    query('[data-all]').onclick = () => { for (const file of visible()) selected.add(file.path); render(); };
    modal.addEventListener('click', async event => {
      const button = event.target.closest('button'); if (!button) return;
      let signal;
      try {
        if (button.dataset.copy) { await navigator.clipboard.writeText(button.dataset.copy); if (!modal.inert) toast('路径已复制'); }
        if (button.dataset.open) await api('/api/attachments/open', 'POST', { path: button.dataset.open });
        if (button.dataset.previewFile) {
          preview?.abort();
          preview = new AbortController();
          signal = preview.signal;
          const row = await api(`/api/attachments/preview?path=${encodeURIComponent(button.dataset.previewFile)}`, 'GET', undefined, { signal });
          if (signal.aborted) return;
          query('[data-preview]').innerHTML = row.kind === 'image' ? `<img alt="${esc(row.name)}" style="max-width:100%;max-height:300px" src="data:${esc(row.mime)};base64,${esc(row.data)}">` : row.kind === 'text' ? `<pre>${esc(row.text)}</pre>` : '<p>此文件暂不支持内置预览，请打开所在目录查看。</p>';
        }
      } catch (error) { if (!signal?.aborted && !modal.inert) toast(error); }
    });
    query('[data-delete]').onclick = async () => {
      if (deleting) return;
      const rows = files.filter(file => selected.has(file.path)), paths = rows.map(row => row.path);
      if (!await confirmAction({ title: '永久删除附件', danger: true, confirmLabel: '永久删除', body: `<p>将删除 ${rows.length} 个附件，共 ${size(rows.reduce((sum, row) => sum + row.size, 0))}。</p><p>影响 ${rows.reduce((sum, row) => sum + row.references.length, 0)} 处会话引用。复制到外部的消息也会失去这些文件，无法恢复。</p>${rows.map(row => `<p>${esc(row.name)}${row.references.length ? `：${row.references.map(ref => esc(ref.title)).join('、')}` : ''}</p>`).join('')}` })) return;
      try {
        deleting = true;
        query('[data-delete]').disabled = true;
        const result = await api('/api/attachments/delete', 'POST', { paths, confirmed: true });
        if (modal.inert) { await refreshClipboard(); return; }
        toast(`已删除 ${result.cleaned} 个附件${result.errors.length ? '；' + result.errors.join('；') : ''}`);
        preview?.abort();
        for (const path of paths) selected.delete(path);
        query('[data-preview]').replaceChildren();
        files = await refresh();
      } catch (error) { if (!modal.inert) toast(error); }
      finally { deleting = false; if (!modal.inert) render(); }
    };
    render(); query('[data-search]').focus();
  };
}
