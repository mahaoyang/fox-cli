import { expertLimits, expertTaskActive } from '../../../shared/contracts/expert.js';
import { providers } from '../../../shared/policies/providers.js';
import { captureNotificationScope, notificationIsCurrent } from '../../core/notifications.js';
import { dismissModal } from '../../ui/dom.js';
import { api } from '../../core/api.js';

const labels = { queued: '排队中', starting: '启动中', running: '执行中', stopping: '停止中', cancelled: '已停止', failed: '失败', succeeded: '已完成', unconfirmed: '结果待核实' };
const endpoint = profile => `/api/instances/${profile}/experts`;
const read = (profile, session, signal) => api(endpoint(profile) + '?sessionId=' + encodeURIComponent(session), 'GET', undefined, { signal });

export function createExpertPanels({ conversationScope, openSession }) {
  return async function handleExpertAction(action, { profile, sessionId, title, mainBot }) {
    const latest = conversationScope.latest('expert-panel');
    if (action === 'main') {
      await api(endpoint(profile), 'PATCH', { sessionId, mainBot: !mainBot });
      return; // The workspace subscription projects the server's choice in all windows.
    }
    const scope = captureNotificationScope();
    const signal = conversationScope.signal();
    let initial;
    try { initial = await read(profile, sessionId, signal); }
    catch (error) { if (latest() && !signal.aborted) throw error; return; }
    if (!latest() || !notificationIsCurrent(scope)) return;
    if (action === 'description') return editDescription(profile, sessionId, title, initial.description);
    if (!initial.mainBot) throw new Error('主 Bot 已变更，请从当前主会话打开');
    openExperts(profile, sessionId, title, initial, openSession);
  };
}

function panel(title, content) {
  const dialog = document.createElement('div'), previous = document.activeElement;
  const controller = new AbortController();
  dialog.className = 'modal expert-dialog';
  dialog.id = 'expert-panel';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', title);
  dialog.innerHTML = `<div class="modal-backdrop"></div><div class="modal-card">
    <header class="modal-head"><h2></h2><button class="secondary-button" data-close>关闭</button></header>
    <section class="modal-content">${content}</section><footer class="modal-footer"><span role="alert"></span></footer></div>`;
  function close() {
    if (controller.signal.aborted) return;
    controller.abort();
    dismissModal(dialog);
    previous?.focus();
  }
  dialog.querySelector('h2').textContent = title;
  dialog.querySelector('[data-close]').onclick = close;
  dialog.querySelector('.modal-backdrop').onclick = close;
  dialog.onkeydown = event => {
    if (event.key === 'Escape') { event.stopPropagation(); close(); }
    if (event.key !== 'Tab') return;
    const items = [...dialog.querySelectorAll(':is(input,textarea,button):not(:disabled):not([hidden])')];
    const first = items[0], last = items.at(-1);
    if (event.shiftKey && event.target === first) { event.preventDefault(); last.focus(); }
    if (!event.shiftKey && event.target === last) { event.preventDefault(); first.focus(); }
  };
  document.body.append(dialog);
  (dialog.querySelector('[autofocus]') || dialog.querySelector('[data-close]')).focus();
  return { dialog, close, signal: controller.signal };
}

function editDescription(profile, sessionId, title, description) {
  const { dialog, close, signal } = panel('会话说明 · ' + title, `
    <p class="field-help">会话名称就是专家名称。可在这里补充职责、擅长的任务和 SOP，也可以留空。主 Bot 能查看说明，派发时专家会收到全文。</p>
    <textarea aria-label="会话说明" maxlength="${expertLimits.description}" rows="14" autofocus placeholder="例如：负责视频剪辑，先检查素材帧率，再按分镜表核对节奏。"></textarea>`);
  const text = dialog.querySelector('textarea'), status = dialog.querySelector('[role=alert]');
  text.value = description;
  text.oninput = () => { status.textContent = `${text.value.length} / ${expertLimits.description}`; };
  text.oninput();
  const save = document.createElement('button');
  save.className = 'primary-button';
  save.textContent = '保存说明';
  dialog.querySelector('footer').append(save);
  save.onclick = async () => {
    save.disabled = text.disabled = true;
    try {
      await api(endpoint(profile), 'PATCH', { sessionId, description: text.value, previous: description });
      close();
    } catch (error) { if (!signal.aborted) status.textContent = error.message; }
    finally { save.disabled = text.disabled = false; }
  };
}

function openExperts(profile, sessionId, title, initial, openSession) {
  const { dialog, close, signal } = panel('专家调度 · ' + title, `
    <p class="field-help">其他会话会自动列在这里，使用各自的账号和工作目录。派发开启新一轮，立即插话加入当前回复，排队会在用户任务结束后逐条发送。主 Bot 正常答完后，委派继续执行。可在主会话单独发送“停止剪辑”、“暂停剪辑的队列”、“恢复剪辑的队列”或“清空剪辑的队列”。清空只移除待发项。发送“把「剪辑」改名为「后期」”或“给自己重写说明”，可修改专家或主 Bot 本身。</p>
    <div data-roles></div>`);
  const list = dialog.querySelector('[data-roles]'), error = dialog.querySelector('[role=alert]');
  const rows = new Map();
  let reading = false, revision = 0;
  function update(row, role) {
    row.roleData = role;
    const job = role.lastJob;
    const running = expertTaskActive(job?.status);
    const caps = role.capabilities;
    const client = caps.simulation ? '模拟测试' : providers[caps.client]?.name || caps.cli;
    const steering = caps.queueOnly ? '此模型忙时仅可排队' : !caps.connected ? '连接后确认插话能力' : caps.steer ? '支持主 Bot 插话' : '不支持主 Bot 插话';
    row.querySelector('[data-cli]').textContent = [client, steering, caps.model, caps.effort].filter(Boolean).join(' · ');
    row.querySelector('strong').textContent = role.name + ' · ' + role.account + ' · ' + role.sessionId.slice(-6);
    row.querySelector('strong').title = role.id;
    row.querySelector('small').textContent = role.description;
    row.querySelector('output').textContent = !role.available ? '未开启跳过审核，无法派发' :
      !running && !role.canStart ? (role.canSteer ? (role.canQueue ? '独立回复中，可立即插话或排队' : '独立回复中，可立即插话') : role.blocked) :
      job ? [labels[job.status], job.text, job.error || job.progress || job.output].filter(Boolean).join(' · ') : '';
    row.querySelector('[data-stop]').hidden = !job?.canCancel;
    row.querySelector('[data-stop]').disabled = !!row.pending;
    row.querySelector('[data-send]').disabled = row.pending || !role.canStart || running;
    row.querySelector('[data-steer]').disabled = row.pending || !role.canSteer;
    const queue = row.querySelector('[data-queue]');
    queue.disabled = row.pending || !(role.canQueue || role.canHold);
    queue.textContent = role.queuePaused ? '暂存（队列已暂停）' : '排队';
    const pending = row.querySelector('[data-pending]');
    const ids = JSON.stringify(role.queued?.map(item => item.jobId));
    if (pending.dataset.ids !== ids) {
      pending.dataset.ids = ids;
      pending.replaceChildren();
      for (const item of role.queued || []) {
        const line = document.createElement('div'), button = document.createElement('button');
        button.textContent = '撤回';
        button.className = 'secondary-button small';
        button.dataset.job = item.jobId;
        line.append('排队中 · ' + item.text + ' ', button);
        pending.append(line);
      }
    }
  }
  function add(role) {
    const row = document.createElement('section');
    row.className = 'expert-role';
    row.innerHTML = `<div><strong></strong><button class="secondary-button small" data-open>打开会话</button></div>
      <small></small><small data-cli></small><output></output><small data-pending></small>
      <input aria-label="任务或插话" placeholder="输入任务或中途补充要求" maxlength="${expertLimits.task}">
      <div data-actions><button class="secondary-button small" data-stop>停止</button><button class="secondary-button small" data-queue>排队</button><button class="secondary-button small" data-steer>立即插话</button><button class="secondary-button small" data-send>主 Bot 派发</button></div>`;
    const text = row.querySelector('input');
    row.querySelector('[data-open]').onclick = () => { close(); openSession(role.profileId, role.sessionId); };
    async function command(action, jobId, queuedOnly) {
      if (row.pending) return;
      revision++;
      row.pending = true;
      error.textContent = '';
      const value = text.value;
      update(row, row.roleData);
      try {
        const hold = action === 'queue' && row.roleData.queuePaused;
        await api(endpoint(profile), 'POST', { sessionId, action, expertId: role.id, jobId, queuedOnly, hold, text: value });
        if (signal.aborted || !row.isConnected) return;
        if (action !== 'cancel' && text.value === value) text.value = '';
        const state = await read(profile, sessionId, signal);
        if (signal.aborted || !row.isConnected) return;
        row.pending = false;
        render(state);
      } catch (e) { if (!signal.aborted) error.textContent = e.message; }
      finally {
        revision++;
        row.pending = false;
        if (!signal.aborted && row.isConnected) update(row, row.roleData);
      }
    }
    row.querySelector('[data-send]').onclick = () => command('start');
    row.querySelector('[data-steer]').onclick = () => command('steer', row.roleData.steerJobId);
    row.querySelector('[data-queue]').onclick = () => command('queue');
    row.querySelector('[data-stop]').onclick = () => command('cancel', row.roleData.lastJob?.jobId);
    row.querySelector('[data-pending]').onclick = event => {
      if (event.target.dataset.job) command('cancel', event.target.dataset.job, true);
    };
    list.append(row);
    rows.set(role.id, row);
    return row;
  }
  function render({ mainBot, roles }) {
    if (!mainBot) { close(); return; }
    const ids = new Set(roles.map(role => role.id));
    for (const [id, row] of rows) if (!ids.has(id)) { row.remove(); rows.delete(id); }
    for (const role of roles) {
      const row = rows.get(role.id) || add(role);
      if (!row.pending) update(row, role);
    }
    if (!roles.length) error.textContent = '新建其他会话后即可派发任务';
  }
  render(initial);
  const timer = setInterval(async () => {
    if (reading) return;
    reading = true;
    const request = revision;
    try {
      const result = await read(profile, sessionId, signal);
      if (!signal.aborted && request === revision) render(result);
    } catch (e) { if (!signal.aborted && request === revision) error.textContent = e.message; }
    finally { reading = false; }
  }, 1500);
  signal.addEventListener('abort', () => clearInterval(timer));
}
