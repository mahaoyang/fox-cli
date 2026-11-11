import { providerFor } from '../../../shared/policies/providers.js';
import { previousAfterDeletion } from '../../modules/selection.js';
import { defaultProfileName } from '../../../shared/policies/names.js';
import { $, icon, esc, toast, confirmAction } from '../../modules/ui.js';
import { api } from '../../modules/api.js';
import { switchPreference, rememberSwitch, browserPreference, rememberBrowserPreference } from '../../modules/preferences.js';

export function createProfilesController({ state, selected, focusAccount, resources, selectInstance, render, clearChatWork, refresh }) {
  function openCreate(item, importOnly = false) {
    $('#modal-delete').classList.toggle('hidden', !item || importOnly);
    const rememberedProvider = browserPreference('creation-provider', 'kiro');
    const providerId = item ? providerFor(item).id : (['codex', 'deepseek', 'factory'].includes(rememberedProvider) ? rememberedProvider : 'kiro');
    $('#field-provider').value = providerId; $('#field-provider').disabled = !!item; $('#provider-label').classList.toggle('hidden', importOnly);
    $('#field-simulation').checked = item ? !!item.simulation : switchPreference('simulation', false);
    $('#field-simulation').disabled = !!item;
    $('#simulation-label').classList.toggle('hidden', importOnly);
    $('#simulation-label').classList.toggle('is-disabled', !!item);
    $('#simulation-label').title = item ? '测试模式在创建后不可更改' : '';
    $('#name-field-row').classList.toggle('hidden', importOnly);
    $('#config-account-methods').classList.toggle('hidden', !item || importOnly);
    $('#modal').classList.remove('hidden'); $('#modal-error').classList.add('hidden'); $('#modal-title').textContent = item ? '编辑配置' : '添加配置';
    if (importOnly) $('#modal-title').textContent = '导入账号';
    $('#field-import').value = ''; $('#import-path-label').classList.remove('hidden'); $('#import-help').classList.remove('hidden'); $('#field-import').placeholder = item?.provider === 'codex' ? '用户目录或 .codex' : state.defaultImportPath || '用户目录、.kiro 或 kiro-cli 登录数据目录';
    updateImportHelp(item?.provider || $('#field-provider').value);
    $('#field-factory-path').value = item?.factoryPath || 'droid';
    $('#field-api-key').value = '';
    if (item && !importOnly) { $('#import-path-label').classList.add('hidden'); $('#import-help').classList.add('hidden'); }
    if (!item && $('#field-simulation').checked) { $('#import-path-label').classList.add('hidden'); $('#import-help').classList.add('hidden'); }
    $('#field-name').value = item?.name || defaultProfileName(providerId, state.instances); $('#modal-save').innerHTML = item ? `保存 ${icon('save')}` : `添加 ${icon('arrow-up-right')}`; $('#modal-save').dataset.id = item?.id || ''; updateProviderFields();
  }
  function updateProviderFields(reset = false) {
    const factory = $('#field-provider').value === 'factory';
    const deepseek = factory || $('#field-provider').value === 'deepseek';
    $('#field-api-key').placeholder = factory ? 'fk-…（编辑时留空保留原 Key）' : 'sk-…（编辑时留空保留原 Key）';
    $('#factory-path-label').classList.toggle('hidden', !factory);
    $('#api-key-label').firstChild.textContent = factory ? 'Factory API Key' : 'DeepSeek API Key';
    $('#api-key-label').classList.toggle('hidden', !deepseek);
    if (deepseek && !factory) {
      $('#import-path-label').classList.add('hidden'); $('#import-help').classList.add('hidden');
      $('#config-account-methods').classList.add('hidden'); $('#simulation-label').classList.add('hidden');
      $('#field-import').value = ''; $('#field-simulation').checked = false;
    } else if (factory) {
      $('#import-path-label').classList.remove('hidden'); $('#import-help').classList.remove('hidden');
      $('#config-account-methods').classList.add('hidden'); $('#simulation-label').classList.add('hidden');
      $('#field-simulation').checked = false;
      $('#field-import').placeholder = '用户目录或 .factory';
    } else if (reset) {
      $('#import-path-label').classList.toggle('hidden', !!$('#modal-save').dataset.id || $('#field-simulation').checked);
      $('#import-help').classList.toggle('hidden', !!$('#modal-save').dataset.id || $('#field-simulation').checked);
      $('#simulation-label').classList.remove('hidden');
    }
  }
  function updateImportHelp(provider) {
    $('#import-help').textContent = provider === 'factory' ? '选择已登录 Droid 的用户目录或 .factory 目录，自动导入登录凭据；也可留空并填写 API Key。' : provider === 'codex'
      ? 'Codex 登录信息位于用户目录的 .codex/auth.json；可选用户目录或 .codex。'
      : 'Kiro CLI 登录库在 Windows %LOCALAPPDATA%\\kiro-cli 或 Linux ~/.local/share/kiro-cli；选择 .kiro 只导入 IDE 设置。代理需单独配置，账号限制出口 IP 时登录和使用保持同一代理。';
  }
  $('#field-provider').onchange = () => { const providerId = $('#field-provider').value; rememberBrowserPreference('creation-provider', providerId); $('#field-name').value = defaultProfileName(providerId, state.instances); $('#field-import').placeholder = providerId === 'codex' ? '用户目录或 .codex' : state.defaultImportPath || '用户目录、.kiro 或 kiro-cli 登录数据目录'; updateImportHelp(providerId); updateProviderFields(true); };
  $('#field-simulation').onchange = () => { const simulated = $('#field-simulation').checked; rememberSwitch('simulation', simulated); $('#import-path-label').classList.toggle('hidden', simulated); $('#import-help').classList.toggle('hidden', simulated); if (simulated) $('#field-import').value = ''; };
  // Session creation options belong to the new session, not global form preferences.

  function closeCreate() { $('#field-api-key').value = ''; $('#modal').classList.add('hidden'); }
  async function saveInstance() {
    if ($('#modal-save').disabled) return;
    $('#modal-save').disabled = true;
    const id = $('#modal-save').dataset.id; const data = { provider: $('#field-provider').value, simulation: $('#field-simulation').checked, importPath: $('#field-import').value.trim().replace(/^["']|["']$/g, '').trim().replaceAll('\\', '/'), name: $('#field-name').value.trim() || defaultProfileName($('#field-provider').value, state.instances) };

    if (data.provider === 'factory') data.factoryPath = $('#field-factory-path').value.trim() || 'droid';
    if (['deepseek', 'factory'].includes(data.provider)) { data.apiKey = $('#field-api-key').value.trim(); if (data.provider === 'deepseek') data.importPath = ''; }
    const button = $('#modal-save'), label = button.innerHTML;
    button.textContent = id ? '保存中…' : '创建中…'; $('#modal-error').classList.add('hidden');
    try {
      const result = id ? await api(`/api/instances/${id}`, 'PATCH', data) : await api('/api/instances', 'POST', data);
      const index = state.instances.findIndex(item => item.id === result.instance.id);
      if (index < 0) state.instances.push(result.instance); else Object.assign(state.instances[index], result.instance);
      resources.hydrate();
      if (!id) { if (state.selected) focusAccount(result.instance.id); else selectInstance(result.instance.id); }
      closeCreate(); render();
      if (data.importPath && result.loginImported === false && providerFor(result.instance).id === 'kiro') toast('设置已导入，但未找到 Kiro CLI 登录凭据；请用此配置的代理登录');

    } catch (e) { $('#modal-error').textContent = e.message; $('#modal-error').classList.remove('hidden'); }
    finally { button.disabled = false; button.innerHTML = label; }

  }
  $('#modal-delete').onclick = async () => {
    const id = selected()?.id;
    if (!id || $('#modal-delete').disabled || $('#modal-save').disabled) return;
    const item = state.instances.find(item => item.id === id);
    if (!await confirmAction({ title: '删除配置', danger: true, confirmLabel: '永久删除', body: `<p class="confirm-name">${esc(item?.name || 'Kiro')}</p><section class="delete-scope"><b>将删除</b><ul><li>此配置的登录信息与设置</li><li>全部会话、聊天记录、输入草稿和任务队列</li><li>此配置专属管理目录及其中全部文件</li></ul></section><section class="delete-scope keep"><b>保留</b><ul><li>用户指定的外部目录及文件</li><li>其他配置与会话</li></ul></section><p class="delete-warning">永久删除，无法恢复。</p>` })) return;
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
      closeCreate(); await refresh();
    } catch (e) { toast(e); }
    finally { $('#modal-delete').disabled = false; $('#modal-save').disabled = false; }
  };
  $('#add-instance').onclick = () => openCreate(); $('#modal-close').onclick = closeCreate; $('#modal-cancel').onclick = closeCreate; $('#modal-save').onclick = saveInstance; $('#edit-instance').onclick = () => openCreate(selected());
  $('#login-provider').onchange = () => $('#login-org-fields').classList.toggle('hidden', $('#login-provider').value !== 'organization');
  $('#login-button').onclick = async () => { try { const item = selected(); $('#login-card').classList.remove('hidden'); $('#login-instructions').textContent = '获取中…'; $('#login-link-wrap').classList.add('hidden'); $('#login-code-wrap').classList.add('hidden'); $('#login-fields').classList.add('hidden'); const data = { provider: $('#login-provider').value, identityProvider: $('#login-start-url').value.trim(), region: $('#login-region').value.trim() }; await api(`/api/instances/${item.id}/login`, 'POST', data); } catch (e) { $('#login-instructions').textContent = e.message; } };
  $('#login-send-response').onclick = async () => { try { const text = $('#login-response').value; await api(`/api/instances/${selected().id}/login-input`, 'POST', { text }); $('#login-response').value = ''; } catch (e) { toast(e); } };

  return { openCreate, closeCreate };
}
