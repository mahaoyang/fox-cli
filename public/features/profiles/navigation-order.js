import { api } from '../../modules/api.js';
import { $, toast } from '../../modules/ui.js';
import { bindSortable } from '../../modules/sortable.js';

export function bindNavigationOrder({ state, refresh, renderList, saveTabOrder, renderSessionTabs }) {
  bindSortable('#instance-list', '.instance-item', async ids => {
    const byId = new Map(state.instances.map(item => [item.id, item]));
    state.instances = ids.map(id => byId.get(id)).filter(Boolean);
    try { await api('/api/order/instances', 'PUT', { ids }); }
    catch (error) { toast(error, { prefix: '配置排序保存失败：', suffix: '' }); await refresh().catch(e => toast(e)); }
  }, { onSettled: renderList });
  bindSortable('#session-tabs', '.session-tab', keys => {
    saveTabOrder(keys);
    $('#session-tabs')._html = null;
    renderSessionTabs();
  }, { handle: null });
}
