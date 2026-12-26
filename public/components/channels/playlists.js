// Keep display state per channel. Passing a signal also opts out of GET coalescing
// across mutations. A write is never cancelled when the panel closes.
export function createPlaylistPanel({ api, listEl, render, toast, confirmAction, updated }) {
  const rows = new Map(), reads = new Map();
  let revision = 0;
  function reset() {
    revision++;
    for (const controller of reads.values()) controller.abort();
    reads.clear();
    rows.clear();
  }
  const url = id => `/api/channels/${encodeURIComponent(id)}/playlists`;
  function close(id) {
    reads.get(id)?.abort();
    reads.delete(id);
    rows.delete(id);
  }
  async function load(id, refresh = false) {
    reads.get(id)?.abort();
    const controller = new AbortController();
    reads.set(id, controller);
    try {
      const result = await api(url(id) + (refresh ? '?refresh=1' : ''), 'GET', undefined, { signal: controller.signal });
      if (controller.signal.aborted) return;
      rows.set(id, Array.isArray(result?.playlists) ? result.playlists : []);
      if (refresh) updated();
      render();
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      if (reads.get(id) === controller) reads.delete(id);
    }
  }
  async function handle(btn, id, action) {
    const view = revision;
    btn.disabled = true;
    try {
      if (action === 'playlists') {
        if (rows.has(id)) { close(id); render(); }
        else await load(id);
        return;
      }
      if (action === 'playlist-refresh') return await load(id, true);
      const pid = btn.dataset.playlistId;
      if (action === 'playlist-copy') {
        if (pid) { await navigator.clipboard.writeText(pid); toast(`已复制播放列表 ID：${pid}`); }
        return;
      }
      if (action === 'playlist-create') {
        const title = listEl.querySelector(`[data-playlist-title="${CSS.escape(id)}"]`)?.value.trim();
        if (!title) return toast('请输入播放列表标题');
        const privacy = listEl.querySelector(`[data-playlist-privacy="${CSS.escape(id)}"]`)?.value || 'private';
        await api(url(id), 'POST', { title, privacy });
      } else if (action === 'playlist-delete') {
        if (!pid || !await confirmAction({ title: '删除播放列表', body: '<p>确定要删除该 YouTube 播放列表吗？</p>', confirmLabel: '删除', danger: true })) return;
        await api(url(id) + '/' + encodeURIComponent(pid), 'DELETE');
      } else return;
      updated();
      if (view !== revision) return;
      if (rows.has(id) || reads.has(id)) {
        try { await load(id); }
        catch { close(id); render(); toast('操作已成功，列表刷新失败，请重新展开查看'); }
      }
    } catch (error) { if (view === revision) toast(error); }
    finally { btn.disabled = false; }
  }
  return { get: id => rows.get(id), close, reset, handle };
}
