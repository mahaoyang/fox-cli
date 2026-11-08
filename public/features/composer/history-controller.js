import { createPromptHistory } from './prompt-history.js';
import { api } from '../../modules/api.js';
import { toast, confirmAction } from '../../modules/ui.js';

// Owns history loading, management and preview; the composer only supplies its boundary.
export function createComposerHistory({ input, selected, confirm }) {
  const cache = new Map(), loads = new Map();
  let generation = 0;
  const preview = document.createElement('div');
  preview.className = 'prompt-history-preview hidden';
  preview.setAttribute('role', 'status');
  preview.setAttribute('aria-label', '历史命令预览，点击或 Enter 确认，Esc 取消');
  input.parentElement.append(preview);
  const navigation = createPromptHistory({ input, scope: () => `${selected()?.id}:${selected()?.sessionId}`,
    entries: () => (cache.get(selected()?.id) || []).map(row => row.text), confirm,
    preview: text => {
      preview.textContent = text === null ? '' : text.replace(/\s*\r?\n\s*/g, ' ↵ ');
      preview.classList.toggle('hidden', text === null);
      input.classList.toggle('is-history-preview', text !== null);
    },
  });
  preview.addEventListener('pointerdown', event => event.preventDefault());
  preview.addEventListener('click', () => { navigation.accept(); input.focus(); });
  async function load(id) {
    const version = (loads.get(id) || 0) + 1; loads.set(id, version);
    const data = await api(`/api/prompt-history?profileId=${encodeURIComponent(id)}`);
    if (loads.get(id) === version) cache.set(id, data.entries);
    return data.entries;
  }
  input.addEventListener('focus', () => {
    const id = selected()?.id;
    if (id) void load(id).catch(() => {});
  });
  const button = document.createElement('button');
  button.type = 'button'; button.className = 'text-button'; button.textContent = '历史命令';
  input.closest('.composer').querySelector('.composer-hint').prepend(button);
  const dialog = document.createElement('dialog');
  dialog.className = 'prompt-history-dialog';
  dialog.innerHTML = '<div class="modal-header"><h2>历史命令</h2><button type="button" data-close>关闭</button></div><p>当前账号跨会话保存最近 1000 条提交记录。选择后回填，不会发送；附件引用不包含文件副本。</p><input type="search" aria-label="搜索历史命令" placeholder="搜索历史命令"><p role="status"></p><div class="prompt-history-list"></div><button type="button" class="text-button danger" data-clear>清空当前账号历史</button>';
  document.body.append(dialog);
  const search = dialog.querySelector('input'), status = dialog.querySelector('[role=status]'), list = dialog.querySelector('.prompt-history-list');
  let profileId, rows = [];
  function render() {
    list.replaceChildren();
    const matches = rows.filter(row => row.text.toLowerCase().includes(search.value.toLowerCase())).reverse();
    status.textContent = `${matches.length} 条记录`;
    for (const row of matches) {
      const entry = document.createElement('details'), summary = document.createElement('summary'), text = document.createElement('pre');
      summary.textContent = `${new Date(row.createdAt).toLocaleString()} · ${row.text.replace(/\s+/g, ' ')}`;
      text.textContent = row.text;
      const use = document.createElement('button'), remove = document.createElement('button');
      use.type = remove.type = 'button'; use.textContent = '回填输入框'; remove.textContent = '删除';
      use.onclick = () => {
        if (selected()?.id !== profileId) return;
        navigation.close(); confirm(row.text); dialog.close(); input.focus();
      };
      remove.onclick = async () => {
        remove.disabled = true;
        const id = profileId, token = generation;
        try { await api('/api/prompt-history', 'DELETE', { profileId: id, id: row.id });
          loads.set(id, (loads.get(id) || 0) + 1);
          cache.set(id, (cache.get(id) || []).filter(item => item.id !== row.id));
          if (token === generation) { rows = rows.filter(item => item.id !== row.id); render(); }
        }
        catch (error) { toast(error); } finally { remove.disabled = false; }
      };
      entry.append(summary, text, use, remove); list.append(entry);
    }
  }
  button.onclick = async () => {
    profileId = selected()?.id; if (!profileId) return;
    const token = ++generation, id = profileId;
    navigation.close(); rows = []; search.value = ''; list.replaceChildren(); status.textContent = '正在加载…'; dialog.showModal();
    try { const result = await load(id); if (token !== generation || !dialog.open) return; rows = result; render(); }
    catch (error) { if (token === generation) status.textContent = `加载失败：${error.message}`; }
  };
  search.oninput = render;
  dialog.querySelector('[data-close]').onclick = () => dialog.close();
  dialog.addEventListener('close', () => { generation++; });
  dialog.querySelector('[data-clear]').onclick = async () => {
    const id = profileId, token = generation;
    if (!await confirmAction({ title: '清空历史命令', body: '<p>永久删除当前账号的历史命令记录，聊天记录不受影响。</p>', danger: true, confirmLabel: '清空' })) return;
    try { await api('/api/prompt-history', 'DELETE', { profileId: id }); loads.set(id, (loads.get(id) || 0) + 1); cache.set(id, []); if (generation === token) { rows = []; render(); } }
    catch (error) { toast(error); }
  };
  return {
    handle: navigation.handle,
    async record(text, item = selected()) {
      if (!item?.id || !text.trim()) return;
      try { await api('/api/prompt-history', 'POST', { profileId: item.id, sessionId: item.sessionId, text }, { retry: false }); await load(item.id); }
      catch (error) { toast(error, { prefix: '历史命令保存失败：', suffix: '' }); }
    },
  };
}
