import { promote } from './account-pool.js';
import { toast } from '../../ui/dom.js';
import { api } from '../../core/api.js';

// Pool order is the account list order; promoting persists it like a manual drag.
export function createAccountOrder({ state, renderList }) {
  let seq = 0, inflight = 0, confirmed = [];
  const current = () => state.instances.map(item => item.id);
  function apply(ids) {
    const byId = new Map(state.instances.map(item => [item.id, item]));
    const ordered = ids.map(id => byId.get(id)).filter(Boolean);
    state.instances = [...ordered, ...state.instances.filter(item => !ordered.includes(item))];
  }
  async function save(ids) {
    const request = ++seq;
    if (!inflight) confirmed = current(); // last order known to be saved
    inflight++;
    apply(ids); renderList();
    try { await api('/api/order/instances', 'PUT', { ids }); confirmed = ids; }
    catch (error) {
      // Only the newest request may roll back, and to the confirmed order, so overlapping saves cannot restore a stale list.
      if (request === seq) { apply(confirmed); renderList(); }
      toast(error, { prefix: '账号顺序保存失败：', suffix: '' });
    }
    finally { inflight--; }
  }
  return { save, moveToFront: id => save(promote(current(), id)) };
}
