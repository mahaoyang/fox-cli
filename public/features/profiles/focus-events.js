import { connectProfileEvents } from '../../core/profile-events.js';

export function createFocusedProfileEvents({ state, focused, renderAccountStatus, renderList, loginInfo, showLogin, resetLogin }) {
  return function syncFocusEvents() {
    state.focusSource?.close(); state.focusSource = null;
    const target = focused();
    if (!target || target.id === state.selected) return;
    const { source, on } = connectProfileEvents(target.id, source => state.focusSource === source && focused()?.id === target.id);
    state.focusSource = source;
    on('ready', e => { target.status = e.status; renderAccountStatus(); renderList(); });
    on('status', e => { const data = e; target.status = data.status; if ('loginPending' in data) target.loginPending = data.loginPending; renderAccountStatus(); renderList(); });
    on('login', e => { const d = e; loginInfo.set(target.id, d); showLogin(d); });
    on('login-exit', e => { const d = e; target.loginPending = false; loginInfo.delete(target.id); resetLogin(d.cancelled ? '已取消' : d.code === 0 ? '登录完成' : (d.text || '登录已结束，保留旧登录')); });
  };
}
