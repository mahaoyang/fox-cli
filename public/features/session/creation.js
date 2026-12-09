import { $, toast } from '../../modules/ui.js';
import { api } from '../../modules/api.js';
import { sessionCreationSettings } from '../../../shared/policies/settings.js';

export function bindSessionCreation({ selected, conversationScope, sessionDialogScope, disconnectProfile, composerDefaults, ensureConnected, applyCreatedSession, focusPromptInput, sessionTools }) {
  $('#session-tab-new').onclick = async () => {
    sessionDialogScope.invalidate();
    const item = selected(), isCurrent = conversationScope.capture(), dialogCurrent = sessionDialogScope.capture();
    if (!item) return;
    try {
      await composerDefaults.refresh(item);
    } catch (error) {
      if (isCurrent() && dialogCurrent()) toast(error, { prefix: '默认值读取失败：', suffix: '' });
      return;
    }
    if (!isCurrent() || !dialogCurrent()) return;
    $('#session-resize').checked = item.settings.autoResize !== false;
    $('#session-auto').checked = item.settings.autoCompact;
    $('#session-threshold').value = item.settings.threshold;
    $('#session-cwd').value = '';
    $('#session-trust-tools').checked = item.settings.trustAllTools;
    $('#session-error').classList.add('hidden');
    $('#session-modal').classList.remove('hidden');
    $('#session-cwd').focus();
  };
  $('#session-close').onclick = $('#session-cancel').onclick = () => { sessionDialogScope.invalidate(); $('#session-modal').classList.add('hidden'); };
  $('#session-create').onclick = async () => {
    const button = $('#session-create');
    if (button.disabled) return;
    const item = selected(), isCurrent = conversationScope.capture(), dialogCurrent = sessionDialogScope.capture(), label = button.textContent;
    const sourceSessionId = item?.sessionId || null;
    button.disabled = true;
    $('#session-modal').classList.add('hidden');
    const panel = document.querySelector('.chat-body');
    const overlay = document.createElement('div');
    overlay.className = 'session-creating-overlay';
    overlay.setAttribute('role', 'status');
    const creatingContent = document.createElement('div');
    const creatingLabel = document.createElement('p'); creatingLabel.textContent = '创建中…';
    const abortCreate = document.createElement('button'); abortCreate.className = 'text-button'; abortCreate.type = 'button'; abortCreate.textContent = '取消并断开';
    let creationAborted = false;
    abortCreate.onclick = () => { creationAborted = true; overlay.remove(); void disconnectProfile(item); };
    creatingContent.append(creatingLabel, abortCreate);
    overlay.append(creatingContent);
    panel.append(overlay);
    let creationFailed = false;
    const releaseCreation = () => { if (!creationFailed) overlay.remove(); };
    const failCreation = error => {
      if (creationAborted) { overlay.remove(); return; }
      creationFailed = true;
      overlay.replaceChildren();
      const content = document.createElement('div');
      const reason = document.createElement('p'); reason.textContent = `创建失败：${error.message || error}`;
      const close = document.createElement('button'); close.className = 'text-button'; close.textContent = '返回会话'; close.onclick = () => overlay.remove();
      content.append(reason, close); overlay.append(content);
    };
    try {
      await composerDefaults.flush(item);
      await sessionTools.flushMounts(item.id, sourceSessionId);
    } catch (error) { failCreation(error); button.disabled = false; return; }
    if (!isCurrent() || !dialogCurrent()) { releaseCreation(); button.disabled = false; return; }
    const request = { sourceSessionId, settings: sessionCreationSettings(item.settings, { autoResize: $('#session-resize').checked, autoCompact: $('#session-auto').checked, threshold: Number($('#session-threshold').value), trustAllTools: $('#session-trust-tools').checked }), cwd: $('#session-cwd').value.trim() };
    button.disabled = true; button.textContent = '创建中…'; $('#session-error').classList.add('hidden');
    try {
      if (!await ensureConnected(item)) throw new Error($('#connection-error').textContent || '连接 CLI 失败');
      const data = await api(`/api/instances/${item.id}/sessions`, 'POST', request);
      applyCreatedSession(item, data, isCurrent() && dialogCurrent());
      if (isCurrent() && dialogCurrent()) { $('#session-modal').classList.add('hidden'); focusPromptInput(); }
    } catch (e) { if (!isCurrent() || !dialogCurrent()) return; failCreation(e); }
    finally { releaseCreation(); button.disabled = false; button.textContent = label; }
  };
}
