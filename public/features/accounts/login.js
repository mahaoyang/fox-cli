import { $, toast } from '../../modules/ui.js';
import { api } from '../../modules/api.js';

// Interactive account login: the link / code readout, cancelling, and restoring it when an account's panel regains focus.
export function createLogin({ focused }) {
  const loginInfo = new Map(); // last login prompt per account, restored when its panel regains focus
  function restoreLogin() { const item = focused(); const data = item && loginInfo.get(item.id); if (data && item.loginPending) showLogin(data); }
  function resetLogin(message = '') {
    for (const id of ['login-link-wrap', 'login-code-wrap', 'login-interaction', 'cancel-login']) $('#' + id).classList.add('hidden');
    $('#login-link').removeAttribute('href'); $('#login-link').textContent = ''; $('#login-code').textContent = ''; $('#login-response').value = '';
    $('#login-instructions').textContent = message; $('#login-button').classList.remove('hidden');
  }
  $('#cancel-login').onclick = async () => {
    const item = focused(); if (!item) return;
    $('#cancel-login').disabled = true;
    try { await api(`/api/instances/${item.id}/login-cancel`, 'POST', {}); loginInfo.delete(item.id); if (focused()?.id === item.id) resetLogin('已取消'); }
    catch (e) { toast(e); }
    finally { $('#cancel-login').disabled = false; }
  };
  function showLogin(data) {
    $('#resource-settings').open = true;
    $('#cancel-login').classList.remove('hidden'); $('#login-button').classList.add('hidden');
    const urls = data.urls || [];
    if (urls.length) {
      const link = urls.find(url => /user_code=|verification|device|authorize/i.test(url)) || urls[0];
      $('#login-link-wrap').classList.remove('hidden'); $('#login-link').href = link; $('#login-link').textContent = link;
      $('#login-instructions').textContent = '在浏览器中打开链接';
      if (data.code && !link.includes(data.code)) { $('#login-code-wrap').classList.remove('hidden'); $('#login-code').textContent = data.code; }
    } else {
      const output = String(data.text || '').replace(/[\r\0]/g, '').trim();
      $('#login-instructions').textContent = output ? output.slice(-500) : '获取中…';
    }
  }
  return { loginInfo, restoreLogin, resetLogin, showLogin };
}
