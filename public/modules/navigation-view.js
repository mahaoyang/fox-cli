import { connectionStatus } from './connection-state.js';
import { esc, icon } from './ui.js';
import { providerFor } from '../../shared/policies/providers.js';
import { profileQuota } from './profile-quota.js';
import { statusCircle, statusTone } from './indicators.js';

// Shared blocks contain presentation only; selection and sorting stay with callers.
function sortHandle() {
  return '<span class="sort-handle" title="拖动排序" aria-hidden="true"><svg viewBox="0 0 12 16"><circle cx="4" cy="3" r="1"/><circle cx="8" cy="3" r="1"/><circle cx="4" cy="8" r="1"/><circle cx="8" cy="8" r="1"/><circle cx="4" cy="13" r="1"/><circle cx="8" cy="13" r="1"/></svg></span>';
}
export function providerMark(profile) {
  const provider = providerFor(profile);
  return `<span class="instance-icon"><img class="provider-icon ${provider.id}-icon" src="${provider.icon}" alt=""></span>`;
}
export function navigationCopy(title, detail, { session = false } = {}) {
  return `<span class="${session ? 'session-copy' : 'instance-item-copy'}"><b>${esc(title)}</b><small>${detail}</small></span>`;
}
export function profileRow(profile, active) {
  const state = connectionStatus(profile);
  const status = state === 'running' ? '已连接' : state === 'login' ? '等待授权' : state === 'error' ? '连接异常' : state === 'connecting' ? '连接中…' : '未连接';
  const detail = `${status} <span class="meta-separator">·</span> ${profile.simulation ? '模拟测试' : profile.proxyConfigured ? esc(profile.proxyType) : '直连'}`;
  return `<button class="instance-item ${active ? 'active' : ''}" data-id="${esc(profile.id)}" title="${esc(profile.name)}">${providerMark(profile)}${navigationCopy(profile.name, detail)}<i data-state="${statusTone(state)}" title="${status}" class="mini-status">${statusCircle}</i>${profileQuota(profile)}${sortHandle()}</button>`;
}
export function sessionRow(session, profile) {
  const active = session.sessionId === profile.sessionId;
  const running = profile.activeSessionIds?.includes(session.sessionId);
  const connected = (active || running) && profile.status === 'running';
  const time = new Date(session.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  return `<button class="session-item ${active ? 'active' : ''}" data-session="${esc(session.sessionId)}" title="${esc(session.title)}"><span class="session-icon">${icon('message-square')}</span>${navigationCopy(session.title, running ? '回复中' : esc(time), { session: true })}<span class="session-status" data-state="${connected ? 'connected' : 'idle'}" title="${running ? '正在回复' : connected ? '当前会话 · 已连接' : '未激活会话'}">${statusCircle}</span>${sortHandle()}</button>`;
}
