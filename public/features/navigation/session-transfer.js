import { providerMark, navigationCopy } from './profile-row.js';
import { confirmAction, esc } from '../../ui/dom.js';
import { providerFor } from '../../../shared/policies/providers.js';
import { statusCircle, statusTone } from '../../ui/indicators.js';

function targetRow(profile, checked, renderUsage) {
  const provider = providerFor(profile);
  return `<label class="instance-item">
    <input type="radio" name="transfer-target" value="${esc(profile.id)}" ${checked ? 'checked' : ''}>
    ${providerMark(profile)}
    ${navigationCopy(profile.name, esc(provider.name))}
    ${renderUsage?.(profile) || ''}
    <i class="mini-status" data-state="${statusTone(profile.status)}">${statusCircle}</i>
  </label>`;
}

// The dialog owns presentation only; the caller owns release, transfer and selection.
export function chooseTransferTarget(profiles, renderUsage) {
  return confirmAction({
    title: '迁移会话',
    confirmLabel: '迁移',
    body: `<p class="muted">选择目标配置，迁移后在该配置继续对话。跨 CLI 使用目标账号的模型、思考深度和审核默认值；同 CLI 尽量保留原参数，不支持时使用目标默认值。每次迁移都以当前文件和对话为准，迁回也不会恢复旧副本。</p><div class="transfer-targets">${profiles.map((profile, index) => targetRow(profile, index === 0, renderUsage)).join('')}</div>`,
    collect: modal => modal.querySelector('[name="transfer-target"]:checked')?.value,
  });
}
