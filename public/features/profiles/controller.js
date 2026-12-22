import { createViewScope } from '../../core/view-scope.js';
import { providerFor } from '../../../shared/policies/providers.js';
import { previousAfterDeletion } from './selection.js';
import { defaultProfileName } from '../../../shared/policies/names.js';
import { $, icon, esc, toast, confirmAction } from '../../ui/dom.js';
import { api } from '../../core/api.js';
import { browserPreference, rememberBrowserPreference } from '../../core/preferences.js';
import { switchPreference, rememberSwitch } from '../settings/form-defaults.js';

export function createProfilesController({ state, selected, focusAccount, resources, selectInstance, render, clearChatWork, refresh, copyCliCommand }) {
  const modalScope = createViewScope(() => $('#modal-save').dataset.id);
  let suggestedName = '';
  function refreshSuggestedName() {
    if ($('#modal-save').dataset.id) return;
    const field = $('#field-name');
    const useDefault = !field.value.trim() || field.value.trim() === suggestedName;
    suggestedName = defaultProfileName($('#field-provider').value, state.instances, $('#field-system-mode').checked);
    if (useDefault) field.value = suggestedName;
  }
  function openCreate(item, importOnly = false) {
    modalScope.invalidate();
    $('#modal-save').disabled = false;
    $('#modal-delete').disabled = false;
    $('#modal-delete').classList.toggle('hidden', !item || importOnly);
    const rememberedProvider = browserPreference('creation-provider', 'claude');
    const providerId = item ? providerFor(item).id : (['claude', 'codex', 'antigravity', 'kiro', 'ccr', 'deepseek'].includes(rememberedProvider) ? rememberedProvider : 'claude');
    $('#field-provider').value = providerId; $('#field-provider').disabled = !!item; $('#provider-label').classList.toggle('hidden', importOnly);
    $('#field-system-mode').checked = item ? !!item.systemMode : false;
    $('#field-system-mode').disabled = !!item;
    $('#system-mode-label').classList.toggle('hidden', importOnly);
    $('#system-mode-label').classList.toggle('is-disabled', !!item);
    $('#system-mode-label').title = item ? '本机系统模式在创建后不可更改' : '';
    $('#field-simulation').checked = item ? !!item.simulation : switchPreference('simulation', false);
    $('#field-simulation').disabled = !!item;
    $('#simulation-label').classList.toggle('hidden', importOnly);
    $('#simulation-label').classList.toggle('is-disabled', !!item);
    $('#simulation-label').title = item ? '测试模式在创建后不可更改' : '';
    $('#name-field-row').classList.toggle('hidden', importOnly);
    $('#config-account-methods').classList.toggle('hidden', !item || importOnly || !!item?.systemMode);
    $('#modal').classList.remove('hidden'); $('#modal-error').classList.add('hidden'); $('#modal-title').textContent = item ? '编辑配置' : '添加配置';
    if (importOnly) $('#modal-title').textContent = '导入账号';
    $('#field-import').value = ''; $('#import-path-label').classList.remove('hidden'); $('#import-help').classList.remove('hidden'); $('#field-import').placeholder = item?.provider === 'codex' ? '用户目录或 .codex' : state.defaultImportPath || '用户目录、.kiro 或 kiro-cli 登录数据目录';
    updateImportHelp(item?.provider || $('#field-provider').value);
    $('#field-api-key').value = '';
    $('#field-ccr-url').value = item?.ccrUrl || '';
    if (item && !importOnly) { $('#import-path-label').classList.add('hidden'); $('#import-help').classList.add('hidden'); }
    if (!item && ($('#field-simulation').checked || $('#field-system-mode').checked)) { $('#import-path-label').classList.add('hidden'); $('#import-help').classList.add('hidden'); }
    $('#system-mode-help').classList.toggle('hidden', importOnly || !$('#field-system-mode').checked);
    suggestedName = '';
    $('#field-name').value = item?.name || ''; $('#modal-save').innerHTML = item ? `保存 ${icon('save')}` : `添加 ${icon('arrow-up-right')}`; $('#modal-save').dataset.id = item?.id || ''; updateProviderFields();
    refreshSuggestedName();
  }
  function updateProviderFields(reset = false) {
    const provider = $('#field-provider').value;
    const apiProvider = ['deepseek', 'ccr'].includes(provider);
    $('#ccr-url-label').classList.toggle('hidden', provider !== 'ccr');
    $('#api-key-label').classList.toggle('hidden', !apiProvider);
    if (apiProvider || ['antigravity', 'claude'].includes(provider)) {
      $('#import-path-label').classList.add('hidden'); $('#import-help').classList.add('hidden');
      $('#config-account-methods').classList.add('hidden'); $('#simulation-label').classList.toggle('hidden', apiProvider);
      $('#system-mode-label').classList.toggle('hidden', apiProvider);
      $('#field-import').value = '';
      if (apiProvider) { $('#field-simulation').checked = false; $('#field-system-mode').checked = false; $('#system-mode-help').classList.add('hidden'); }
    } else if (reset) {
      const hideImport = !!$('#modal-save').dataset.id || $('#field-simulation').checked || $('#field-system-mode').checked;
      $('#import-path-label').classList.toggle('hidden', hideImport);
      $('#import-help').classList.toggle('hidden', hideImport);
      $('#simulation-label').classList.remove('hidden');
      $('#system-mode-label').classList.remove('hidden');
    }
  }
  function updateImportHelp(provider) {
    $('#import-help').textContent = provider === 'codex'
      ? 'Codex 登录信息位于用户目录的 .codex/auth.json；可选用户目录或 .codex。'
      : 'Kiro CLI 登录库在 Windows %LOCALAPPDATA%\\kiro-cli 或 Linux ~/.local/share/kiro-cli；选择 .kiro 只导入 IDE 设置。代理需单独配置，账号限制出口 IP 时登录和使用保持同一代理。';
  }
  $('#field-provider').onchange = () => { const providerId = $('#field-provider').value; rememberBrowserPreference('creation-provider', providerId); $('#field-import').placeholder = providerId === 'codex' ? '用户目录或 .codex' : state.defaultImportPath || '用户目录、.kiro 或 kiro-cli 登录数据目录'; updateImportHelp(providerId); updateProviderFields(true); refreshSuggestedName(); };
  $('#field-system-mode').onchange = () => {
    const systemMode = $('#field-system-mode').checked;
    if (systemMode) { $('#field-simulation').checked = false; rememberSwitch('simulation', false); }
    const hideImport = systemMode || $('#field-simulation').checked || ['antigravity', 'claude'].includes($('#field-provider').value);
    $('#import-path-label').classList.toggle('hidden', hideImport);
    $('#import-help').classList.toggle('hidden', hideImport);
    $('#system-mode-help').classList.toggle('hidden', !systemMode);
    if (systemMode) $('#field-import').value = '';
    refreshSuggestedName();
  };
  $('#field-simulation').onchange = () => {
    const simulated = $('#field-simulation').checked;
    if (simulated) { $('#field-system-mode').checked = false; $('#system-mode-help').classList.add('hidden'); }
    const hideImport = simulated || $('#field-system-mode').checked || ['antigravity', 'claude'].includes($('#field-provider').value);
    rememberSwitch('simulation', simulated);
    $('#import-path-label').classList.toggle('hidden', hideImport);
    $('#import-help').classList.toggle('hidden', hideImport);
    if (simulated) $('#field-import').value = '';
    refreshSuggestedName();
  };
  // Session creation options belong to the new session, not global form preferences.

  function closeCreate() { modalScope.invalidate(); $('#field-api-key').value = ''; $('#modal').classList.add('hidden'); }
  async function saveInstance() {
    if ($('#modal-save').disabled) return;
    $('#modal-save').disabled = true;
    const isCurrent = modalScope.capture();
    const id = $('#modal-save').dataset.id; const systemMode = $('#field-system-mode').checked; const name = $('#field-name').value.trim(); const data = { provider: $('#field-provider').value, simulation: systemMode ? false : $('#field-simulation').checked, systemMode, importPath: systemMode ? '' : $('#field-import').value.trim().replace(/^["']|["']$/g, '').trim().replaceAll('\\', '/'), name: id || name !== suggestedName ? name : '' };

    if (['deepseek', 'ccr'].includes(data.provider)) { data.apiKey = $('#field-api-key').value.trim(); data.importPath = ''; }
    if (data.provider === 'ccr') data.ccrUrl = $('#field-ccr-url').value.trim();
    const button = $('#modal-save'), label = button.innerHTML;
    button.textContent = id ? '保存中…' : '创建中…'; $('#modal-error').classList.add('hidden');
    try {
      const result = id ? await api(`/api/instances/${id}`, 'PATCH', data) : await api('/api/instances', 'POST', data);
      const index = state.instances.findIndex(item => item.id === result.instance.id);
      if (index < 0) state.instances.push(result.instance);
      else {
        const { sessionId, ...metadata } = result.instance;
        Object.assign(state.instances[index], metadata);
      }
      resources.hydrate();
      if (!isCurrent()) { render(); return; }
      if (!id) { if (state.selected) focusAccount(result.instance.id); else selectInstance(result.instance.id); }
      closeCreate(); render();
      if (data.importPath && result.loginImported === false && providerFor(result.instance).id === 'kiro') toast('设置已导入，但未找到 Kiro CLI 登录凭据；请用此配置的代理登录');

    } catch (e) {
      if (isCurrent()) { $('#modal-error').textContent = e.message; $('#modal-error').classList.remove('hidden'); }
    } finally {
      if (isCurrent()) { button.disabled = false; button.innerHTML = label; }
    }

  }
  $('#modal-delete').onclick = async () => {
    const id = $('#modal-save').dataset.id, isCurrent = modalScope.capture();
    if (!id || $('#modal-delete').disabled || $('#modal-save').disabled) return;
    const item = state.instances.find(item => item.id === id);
    const deleteBody = item?.systemMode
      ? `<p class="confirm-name">${esc(item?.name || 'Kiro')}</p><section class="delete-scope"><b>将删除</b><ul><li>此配置在 Fox CLI 中的会话记录、输入草稿和任务队列</li><li>此配置在 Fox CLI 下的元数据目录</li></ul></section><section class="delete-scope keep"><b>保留</b><ul><li>本机 CLI 登录信息与系统配置目录（不受影响）</li><li>用户指定的外部目录及文件</li><li>其他配置与会话</li></ul></section><p class="delete-warning">永久删除，无法恢复。</p>`
      : `<p class="confirm-name">${esc(item?.name || 'Kiro')}</p><section class="delete-scope"><b>将删除</b><ul><li>此配置的登录信息与设置</li><li>全部会话、聊天记录、输入草稿和任务队列</li><li>此配置专属管理目录及其中全部文件</li></ul></section><section class="delete-scope keep"><b>保留</b><ul><li>用户指定的外部目录及文件</li><li>其他配置与会话</li></ul></section><p class="delete-warning">永久删除，无法恢复。</p>`;
    if (!await confirmAction({ title: '删除配置', danger: true, confirmLabel: '永久删除', body: deleteBody })) return;
    if (!isCurrent()) return;
    $('#modal-delete').disabled = true; $('#modal-save').disabled = true;
    try {
      const nextId = previousAfterDeletion(state.instances, id);
      await api(`/api/instances/${id}`, 'DELETE');
      clearChatWork(id);
      if (state.focus === id) focusAccount(null);
      if (state.selected === id) {
        state.source?.close(); state.source = null; state.selected = nextId;
        state.messages = []; state.commands = []; state.initialized = null; state.busy = false;
        $('#connection-error').classList.add('hidden');
      }
      if (isCurrent()) closeCreate();
      await refresh();
    } catch (e) { toast(e); }
    finally { if (isCurrent()) { $('#modal-delete').disabled = false; $('#modal-save').disabled = false; } }
  };
  $('#add-instance').onclick = () => openCreate(); $('#modal-close').onclick = closeCreate; $('#modal-cancel').onclick = closeCreate; $('#modal-save').onclick = saveInstance; $('#edit-instance').onclick = () => openCreate(selected());
  $('#login-provider').onchange = () => $('#login-org-fields').classList.toggle('hidden', $('#login-provider').value !== 'organization');
  $('#login-button').onclick = async () => { try { const item = selected(); if (['antigravity', 'claude'].includes(item?.provider)) return copyCliCommand(true); $('#login-card').classList.remove('hidden'); $('#login-instructions').textContent = '获取中…'; $('#login-link-wrap').classList.add('hidden'); $('#login-code-wrap').classList.add('hidden'); $('#login-fields').classList.add('hidden'); const data = { provider: $('#login-provider').value, identityProvider: $('#login-start-url').value.trim(), region: $('#login-region').value.trim() }; await api(`/api/instances/${item.id}/login`, 'POST', data); } catch (e) { $('#login-instructions').textContent = e.message; } };
  $('#login-send-response').onclick = async () => { try { const text = $('#login-response').value; await api(`/api/instances/${selected().id}/login-input`, 'POST', { text }); $('#login-response').value = ''; } catch (e) { toast(e); } };

  return { openCreate, closeCreate };
}
