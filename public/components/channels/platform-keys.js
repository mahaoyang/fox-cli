import { api } from '../../core/api.js';
import { $, downloadJson, esc } from '../../ui/dom.js';

export const PLATFORM_LABELS = {
  youtube: 'YouTube',
  bilibili: 'Bilibili',
  tiktok: 'TikTok',
  xiaohongshu: '小红书',
  x: 'X (Twitter)',
  other: '其他',
};

const KIND_LABELS = {
  api_key: 'API Key',
  oauth_json: 'OAuth JSON',
  cookie: 'Cookie',
  other: '其他凭据',
};

// Shared platform credentials: detection, import, export and the saved list.
export function createPlatformKeys({ toast, refreshStatus }) {
  const keysCountEl = $('#channels-keys-count');
  const dropzone = $('#channel-key-dropzone');
  const keyPlatformSelect = $('#channel-key-platform');
  const keyKindSelect = $('#channel-key-kind');
  const keyNameInput = $('#channel-key-name');
  const keyValueInput = $('#channel-key-value');
  const keyFileInput = $('#channel-key-file');
  const keyExportBtn = $('#channel-key-export');
  const keyActiveCheckbox = $('#channel-key-active');
  const keySaveBtn = $('#channel-key-save');
  const keysListEl = $('#channel-keys-list');
  let pendingFileName = '';

  function detectAndFillKey(text, fileName = '') {
    const trimmed = String(text || '').trim();
    if (!trimmed) return;
    keyValueInput.value = trimmed;
    pendingFileName = fileName || '';
    if (fileName && !keyNameInput.value.trim()) {
      keyNameInput.value = fileName.replace(/\.(json|txt|key)$/i, '');
    }
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed);
        keyKindSelect.value = 'oauth_json';
        if (parsed.platform && PLATFORM_LABELS[String(parsed.platform).toLowerCase()]) {
          keyPlatformSelect.value = String(parsed.platform).toLowerCase();
        } else if (parsed.installed || parsed.web || parsed.oauth_client) {
          keyPlatformSelect.value = 'youtube';
        }
        if (!keyNameInput.value.trim()) {
          if (parsed.schema_version) {
            keyNameInput.value = `${keyPlatformSelect.value} 规范凭据`;
          } else if (parsed.installed || parsed.web || parsed.oauth_client) {
            keyNameInput.value = 'YouTube OAuth Client';
          }
        }
        return;
      } catch {}
    }
    if (/^AIza[0-9A-Za-z_-]{20,}$/.test(trimmed)) {
      keyPlatformSelect.value = 'youtube';
      keyKindSelect.value = 'api_key';
      if (!keyNameInput.value.trim()) keyNameInput.value = 'YouTube Data API Key';
    }
  }

  async function handleImportedFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      detectAndFillKey(text, file.name);
      toast(`已载入文件 ${file.name}，点击“保存 Key”生效`);
    } catch (err) {
      toast(err);
    }
  }

  keyFileInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    await handleImportedFile(file);
    keyFileInput.value = '';
  });

  keyExportBtn?.addEventListener('click', async () => {
    keyExportBtn.disabled = true;
    try {
      const payload = await api('/api/channels/keys/export');
      downloadJson('youtube.json', payload);
      toast('已导出 youtube.json');
    } catch (err) {
      toast(err);
    } finally {
      keyExportBtn.disabled = false;
    }
  });

  keyValueInput?.addEventListener('paste', () => {
    setTimeout(() => detectAndFillKey(keyValueInput.value), 0);
  });

  if (dropzone) {
    const stop = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };
    ['dragenter', 'dragover'].forEach(ev => {
      dropzone.addEventListener(ev, (e) => {
        stop(e);
        dropzone.classList.add('is-dragover');
      });
    });
    ['dragleave', 'drop'].forEach(ev => {
      dropzone.addEventListener(ev, (e) => {
        stop(e);
        dropzone.classList.remove('is-dragover');
      });
    });
    dropzone.addEventListener('drop', async (e) => {
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        await handleImportedFile(file);
        return;
      }
      const text = e.dataTransfer?.getData('text/plain');
      if (text) detectAndFillKey(text);
    });
  }

  keySaveBtn?.addEventListener('click', async () => {
    const value = keyValueInput.value.trim();
    if (!value) {
      toast('请先粘贴 Key / JSON 内容或拖入配置文件');
      return;
    }
    keySaveBtn.disabled = true;
    try {
      await api('/api/channels/keys', 'POST', {
        platform: keyPlatformSelect.value,
        kind: keyKindSelect.value,
        name: keyNameInput.value.trim(),
        fileName: pendingFileName,
        value,
        active: keyActiveCheckbox.checked,
      });
      keyNameInput.value = '';
      keyValueInput.value = '';
      pendingFileName = '';
      toast('平台 Key 已保存');
      await refreshStatus();
    } catch (error) {
      toast(error);
    } finally {
      keySaveBtn.disabled = false;
    }
  });

  function renderKeys(platformKeys = []) {
    keysCountEl.textContent = String(platformKeys.length);
    if (!platformKeys.length) {
      keysListEl.innerHTML = '<p class="settings-note">还没有保存的平台 Key。请在上方粘贴或拖入 .json / .txt 配置文件添加。</p>';
      return;
    }
    keysListEl.innerHTML = platformKeys.map(k => {
      const platLabel = PLATFORM_LABELS[k.platform] || k.platform;
      const kindLabel = KIND_LABELS[k.kind] || k.kind;
      return `
        <div class="channel-card" data-key-id="${esc(k.id)}">
          <div class="channel-card-head">
            <div class="channel-card-info">
              <div class="channel-card-title">
                <b>${esc(k.name)}</b>
                <span class="status-badge">${esc(platLabel)}</span>
                <span class="status-badge">${esc(kindLabel)}</span>
                ${k.active ? '<span class="status-badge ok">当前启用</span>' : ''}
              </div>
              <div class="channel-card-meta platform-key-preview">
                ${esc(k.preview || '已配置')}
                ${k.fileName ? ` · 文件: ${esc(k.fileName)}` : ''}
              </div>
            </div>
            <div class="channel-card-actions">
              ${!k.active ? `<button class="compact-action" data-key-action="activate" data-id="${esc(k.id)}">启用</button>` : ''}
              <button class="compact-action" data-key-action="copy" data-id="${esc(k.id)}">复制</button>
              <button class="compact-action danger" data-key-action="delete" data-id="${esc(k.id)}">删除</button>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  keysListEl?.addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-key-action]');
    if (!btn) return;
    const action = btn.dataset.keyAction;
    const id = btn.dataset.id;

    if (action === 'activate') {
      btn.disabled = true;
      try {
        await api(`/api/channels/keys/${encodeURIComponent(id)}/activate`, 'POST');
        toast('已切换当前启用的平台 Key');
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'copy') {
      btn.disabled = true;
      try {
        const res = await api(`/api/channels/keys/${encodeURIComponent(id)}/reveal`);
        await navigator.clipboard.writeText(res.value || '');
        toast('已复制到剪贴板');
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'delete') {
      btn.disabled = true;
      try {
        await api(`/api/channels/keys/${encodeURIComponent(id)}`, 'DELETE');
        toast('平台 Key 已删除');
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
    }
  });

  return { render: renderKeys };
}
