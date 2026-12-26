// Only inbound work belongs here. Viewing status, opening memory and publishing
// a video never schedule a sweep. Interactive catalog reads use the CLI cache.
const DAY = 86400;
const HOUR = 3600;
const HISTORY_LIMIT = 50;
const METRICS_START = '2020-01-01';
const METRICS_LIMIT = 200;
const due = stamp => !Date.parse(stamp) || Date.now() - Date.parse(stamp) >= DAY * 1000;

// A recent one-video query or a historical window cannot stand in for the daily sweep.
function metricsStamp(channel) {
  const query = channel.last_metrics_query;
  const today = new Date();
  const localDate = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  if (query?.start_date !== METRICS_START || query.end_date !== localDate ||
      query.video_ids?.length !== 0 || !(query.max_results >= METRICS_LIMIT) ||
      query.youtube_channel_id !== channel.youtube_channel_id || query.connection_revision !== channel.connection_revision) return '';
  return channel.last_metrics_at;
}

export function createChannelSync({ runBridge, installed, avatarUrl, background }) {
  const active = new Map(), avatarAttempts = new Map();
  function once(id, area, work) {
    const key = JSON.stringify([id, area]);
    if (!active.has(key)) {
      const task = Promise.resolve().then(work).finally(() => active.delete(key));
      active.set(key, task);
    }
    return active.get(key);
  }

  // The same operation serves overlapping timer, authorization and manual requests.
  function history(id, limit, manual) {
    return once(id, 'history', async () => {
      const rows = await runBridge(['memory', 'sync', '--max-results', String(limit),
        '--max-age', String(manual ? 0 : DAY), '--', id], { timeout: 120000, channelId: id });
      return { rows, limit, manual };
    }).then(result => {
      if (manual && (limit > result.limit || (!result.manual && !result.rows?.length))) {
        return history(id, limit, true);
      }
      return result.rows;
    });
  }

  async function syncChannel(channelId, { maxResults = 50 } = {}) {
    const id = String(channelId || '').trim();
    if (!id) throw Object.assign(new Error('缺少频道标识'), { status: 400 });
    return history(id, Math.max(1, Math.min(200, Math.trunc(Number(maxResults)) || 50)), true);
  }

  const warn = (id, area) => error => console.warn(`频道 ${id} ${area}失败: ${error.message}`);

  // At most one attempt per channel a day; never rejects.
  function refreshAvatar(id) {
    return once(id, 'avatar', async () => {
      if (Date.now() - (avatarAttempts.get(id) ?? 0) < DAY * 1000 || await avatarUrl(id)) return;
      avatarAttempts.set(id, Date.now());
      await runBridge(['channel', 'verify', '--avatar-only', '--', id], { channelId: id, timeout: 30000 });
    }).catch(warn(id, '头像获取'));
  }

  // Asked for by the user: always replaces the stored picture. The CLI treats a failed download as
  // best effort, so only a new file version proves that it was saved.
  function syncAvatar(id) {
    return once(id, 'avatar-sync', async () => {
      const before = await avatarUrl(id);
      await runBridge(['channel', 'verify', '--avatar-only', '--', id], { channelId: id, timeout: 30000 });
      const after = await avatarUrl(id);
      return Boolean(after) && after !== before;
    }).catch(error => { warn(id, '头像同步')(error); return false; });
  }

  async function runDue(channel) {
    if (channel.status !== 'active') return;
    const id = channel.id;
    if (channel.youtube_channel_id && (due(channel.last_synced_at) || !(channel.last_sync_limit >= HISTORY_LIMIT))) {
      await history(id, HISTORY_LIMIT, false).catch(warn(id, '往期同步'));
    }
    if (!channel.oauth_token_path) return;
    await refreshAvatar(id);
    for (const [action, stamp, args, timeout] of [
      ['sync', metricsStamp(channel), ['--start-date', METRICS_START, '--max-results', String(METRICS_LIMIT)], 120000],
      ['sync-reach', channel.last_reach_at, ['--no-create'], 300000],
    ]) {
      if (!due(stamp)) continue;
      await once(id, action, () => runBridge(['analytics', action, ...args, '--max-age', String(DAY), '--', id],
        { timeout, channelId: id })).catch(warn(id, action));
    }
  }

  function sweep(onlyId) {
    return once(onlyId, 'sweep', async () => {
      if (!(await installed())) return;
      for (const channel of await runBridge(['channel', 'list'])) {
        if (!onlyId || onlyId === channel.id) await once(channel.id, 'due', () => runDue(channel));
      }
    }).catch(error => console.warn(`频道同步失败: ${error.message}`));
  }
  if (background) {
    setTimeout(sweep, 120000).unref();
    setInterval(sweep, HOUR * 1000).unref();
  }
  return {
    syncChannel, sweep, refreshAvatar, syncAvatar,
    authorized(id) { avatarAttempts.delete(id); if (background) void sweep(id); },
    forget(id) { avatarAttempts.delete(id); },
  };
}
