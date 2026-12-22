import { connectionStatus } from '../../core/connection-state.js';
import { $ } from '../../ui/dom.js';
import { statusTone } from '../../ui/indicators.js';

const chipLabels = { running: '已连接', connecting: '连接中…', error: '连接失败', login: '等待授权' };

// Connection chip, sign-in and connect/disconnect buttons of the focused account.
export function createAccountStatus({ focused, stoppingProfiles }) {
  function renderAccountStatus() {
    const item = focused();
    const status = connectionStatus(item, item?.status);
    const stopping = !!item && stoppingProfiles.has(item.id);
    $('#cancel-login').classList.toggle('hidden', !(item?.loginPending || status === 'login'));
    $('#login-button').classList.toggle('hidden', !!(item?.loginPending || status === 'login' || item?.simulation || item?.systemMode || ['deepseek', 'ccr'].includes(item?.provider)));
    $('#login-button').textContent = ['antigravity', 'claude'].includes(item?.provider) ? '复制终端登录命令' : '获取登录链接';
    $('#import-account').classList.toggle('hidden', ['deepseek', 'ccr', 'antigravity', 'claude'].includes(item?.provider));
    const chip = $('#status-chip');
    chip.dataset.state = statusTone(status);
    chip.classList.toggle('running', status === 'running');
    chip.innerHTML = `<i></i>${chipLabels[status] || '未连接'}`;
    const connectButton = $('#connect-button');
    connectButton.classList.toggle('hidden', !item || status === 'running' || status === 'login');
    connectButton.disabled = status === 'connecting' || stopping;
    connectButton.textContent = status === 'connecting' ? '连接中…' : status === 'error' ? '重试' : '连接';
    const stopButton = $('#stop-button');
    const canStop = !!item && (status === 'running' || status === 'connecting' || !!(item.activeSessionIds?.length));
    stopButton.classList.toggle('hidden', !canStop);
    stopButton.disabled = stopping;
    stopButton.textContent = stopping ? '断开中…' : '断开';
    stopButton.title = status === 'connecting' ? '取消连接并断开代理' : '手动断开连接并停止进行中的任务';
  }
  return { renderAccountStatus };
}

export function bindAccountDialog({ focused, focusAccount, openCreate, closeCreate }) {
  const modal = $('#accounts-modal');
  const close = () => modal.classList.add('hidden');
  // The account page opens on the chat's own account.
  $('#account-open').addEventListener('click', () => { focusAccount(null); modal.classList.remove('hidden'); });
  $('#accounts-close').onclick = close;
  modal.querySelector('.modal-backdrop').onclick = close;
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !document.querySelector('.modal:not(.hidden):not(#accounts-modal)')) close();
  });
  $('#import-account').onclick = () => openCreate(focused(), true);
  $('#config-import').onclick = () => {
    $('#import-path-label').classList.remove('hidden');
    $('#import-help').classList.remove('hidden');
    $('#field-import').focus();
  };
  $('#config-login').onclick = () => {
    closeCreate();
    $('#resource-settings').open = true;
    $('#login-button').click();
  };
}
