import { esc, toast, confirmAction } from '../../modules/ui.js';
import { api } from '../../modules/api.js';

// Requests the CLI raises mid-turn: tool permission, questions and links to open.
export function createAgentRequests() {
  async function showPermission(d, instanceId) {
    const params = d.params || {};
    if (params.questions) {
      const answers = await confirmAction({ title: 'Codex 需要补充信息', confirmLabel: '提交', body: params.questions.map((q,i) => `<label>${esc(q.question)}${q.options?.length ? `<small>${q.options.map(o => esc(o.label + '：' + o.description)).join('<br>')}</small>` : ''}<input autocomplete="off" type="${q.isSecret ? 'password' : 'text'}" data-answer="${i}" /></label>`).join(''), collect: modal => Object.fromEntries(params.questions.map((q,i) => [q.id, { answers: [modal.querySelector(`[data-answer="${i}"]`).value] }])) });
      return api(`/api/instances/${instanceId}/permission`, 'POST', { requestId: d.id, answers: answers || {} }).catch(e => toast(e));
    }
    const options = params.options || []; if (!options.length) return;
    const label = params.toolCall?.title || 'CLI 请求执行操作'; const chosen = await confirmAction({ title: '操作审核', body: `<p>${esc(label)}</p>`, confirmLabel: options.find(o => o.kind?.startsWith('allow'))?.name || '允许', cancelLabel: '拒绝' });
    const option = options.find(o => chosen ? o.kind?.startsWith('allow') : o.kind?.startsWith('reject')) ;
    if (!option) return toast('代理未提供对应的权限选项，未提交授权');
    api(`/api/instances/${instanceId}/permission`, 'POST', { requestId: d.id, optionId: option.optionId }).catch(e => toast(e));
  }
  async function showExternalUrl(d) { const link = d.url || d.externalUrl; if (!link || !/^https?:\/\//i.test(link)) return; if (await confirmAction({ title: '打开链接', body: `<p>Kiro 请求在新标签页打开：</p><p class="confirm-path">${esc(link)}</p>`, confirmLabel: '打开' })) window.open(link, '_blank', 'noopener'); }
  return { showPermission, showExternalUrl };
}
