import { connectionStatus } from './connection-state.js';
import { esc } from './ui.js';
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
export function profileRow(profile, active, pool = {}) {
  const state = connectionStatus(profile);
  const status = state === 'running' ? '已连接' : state === 'login' ? '等待授权' : state === 'error' ? '连接异常' : state === 'connecting' ? '连接中…' : '未连接';
  const detail = `${status} <span class="meta-separator">·</span> ${profile.simulation ? '模拟测试' : profile.proxyConfigured ? esc(profile.proxyType) : '直连'}${pool.rank && pool.exhausted ? ` <span class="meta-separator">·</span> 已用尽` : ''}`;
  return `<div class="instance-item ${active ? 'active' : ''}" data-id="${esc(profile.id)}" title="${esc(profile.name)}"><button class="profile-select" type="button" data-id="${esc(profile.id)}">${providerMark(profile)}${navigationCopy(profile.name, detail)}</button><i data-state="${statusTone(state)}" title="${status}" class="mini-status">${statusCircle}</i>${profileQuota(profile)}<button type="button" class="profile-refresh" data-id="${esc(profile.id)}" title="${profile.provider === 'factory' ? 'Factory ACP 未提供账号额度查询' : '查询额度'}" aria-label="查询 ${esc(profile.name)} 的额度" ${profile.status !== 'running' || profile.provider === 'factory' ? 'disabled' : ''}>↻</button>${sortHandle()}</div>`;
}
