import { api } from '../../modules/api.js';
import { $, toast } from '../../modules/ui.js';

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
    else {
      const input = document.createElement('textarea');
      input.value = text;
      document.body.append(input);
      try {
        input.select();
        if (!document.execCommand('copy')) throw new Error('copy failed');
      } finally { input.remove(); }
    }
    return true;
  } catch { toast('浏览器未允许复制，请选中内容手动复制'); return false; }
}

export function createCliCommandCopy({ focused, accountScope }) {
  return async function copyCliCommand(login = false) {
    const item = focused();
    if (!item) return;
    const current = accountScope.latest('cli-command');
    const cwd = item.conversations?.find(c => c.sessionId === item.sessionId)?.cwd || item.cwd;
    const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
    try {
      const { binary, env: serverEnv, args = [], unsetEnv = [] } = await api('/api/cli-command', 'POST', { id: item.id, login });
      if (!current()) return;
      // The server decides whether HOME is the real user home or the account directory.
      const { APPDATA, LOCALAPPDATA, ...env } = serverEnv;
      if (item.platform === 'win32') {
        const ps = value => "'" + value.replaceAll("'", "''") + "'";
        const windowsEnv = { ...env, APPDATA, LOCALAPPDATA };
        const unset = unsetEnv.map(key => `Remove-Item -LiteralPath ${ps('Env:' + key)} -ErrorAction SilentlyContinue; `).join('');
        if (await copyText(`Set-Location -LiteralPath ${ps(cwd)}; ${unset}${Object.entries(windowsEnv).map(([k,v]) => `$env:${k}=${ps(v)}`).join('; ')}; $env:PATH=${ps(binary.slice(0, Math.max(binary.lastIndexOf('\\'), binary.lastIndexOf('/'))))}+[IO.Path]::PathSeparator+$env:PATH; & ${[binary, ...args].map(ps).join(' ')}`) && login && current()) toast('登录命令已复制，请在终端运行');
        return;
      }
      if (await copyText(`cd -- ${quote(cwd)} && env ${unsetEnv.map(key => `-u ${quote(key)} `).join('')}${Object.entries(env).map(([k, v]) => `${k}=${quote(v)}`).join(' ')} PATH=${quote(binary.includes('/') ? binary.slice(0, binary.lastIndexOf('/')) : '.')}:"$PATH" ${[binary, ...args].map(quote).join(' ')}`) && login && current()) toast('登录命令已复制，请在终端运行');
    } catch (e) { if (current()) toast(e); }
  };
}

export function bindProfileActions({ state, focused, selected, connectSelected, ensureConnected, disconnectProfile, renderAccountStatus, renderList, accountScope, conversationScope, copyCliCommand }) {
  $('#start-button').onclick = connectSelected;
  $('#connect-button').onclick = async () => {
    const item = focused();
    if (!item) return;
    if (item.id === state.selected) return connectSelected();
    await ensureConnected(item); renderAccountStatus(); renderList();
  };
  $('#stop-button').onclick = () => disconnectProfile(focused());
  $('#copy-login').onclick = () => copyText($('#login-link').href);
  $('#copy-code').onclick = () => copyText($('#login-code').textContent);
  for (const [button, target, chat] of [['#open-workspace', 'workspace'], ['#workspace-directory-shortcut', 'workspace'], ['#open-session-directory', 'session'], ['#session-directory-shortcut', 'session', true]]) {
    $(button).onclick = async () => {
      const item = chat ? selected() : focused(); if (!item || (target === 'session' && !item.sessionId)) return;
      const current = (chat ? conversationScope : accountScope).capture();
      try { await api(`/api/instances/${item.id}/open-directory`, 'POST', { target, sessionId: item.sessionId }); }
      catch (e) { if (current()) toast(e); }
    };
  }
  $('#copy-cli').onclick = () => copyCliCommand();
}
