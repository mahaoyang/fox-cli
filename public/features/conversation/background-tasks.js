import { api } from '../../core/api.js';
import { dismissModal } from '../../ui/dom.js';

// A bare command is reduced to what it runs: "cd /a/web && PORT=1 npm run dev -- --host" reads "npm run dev · web".
const PORT = /(?:\bPORT=|--port[= ]|(?:^|\s)-p |(?:localhost|127\.0\.0\.1|0\.0\.0\.0):|\bhttp\.server )(\d{2,5})(?![\d.])/;
// "mkdir -p 2026" is a folder, not a port.
export const commandPort = command => PORT.exec(String(command).replace(/\bmkdir\b[^;&\n]*/g, ''))?.[1] || '';

export function describeCommand(command) {
  let folder = '';
  const steps = String(command).split(/\s*(?:&&|;|\n)\s*/).filter(step => {
    const cd = /^cd\s+["']?(.+?)["']?\/?$/.exec(step);
    if (cd) folder = cd[1].split(/[\\/]/).pop();
    return step && !cd && !/^(export|source|set|sleep|echo)\b/.test(step);
  });
  const words = (steps.at(-1) || String(command)).split(/\s*[|>]/)[0].split(/\s+/)
    .filter(word => word && !/^(\w+=|-|[\d:]*$)|^(nohup|env|exec|time)$/.test(word));
  const name = words.slice(0, 3).map(word => word.split(/[\\/]/).pop() || word).join(' ') || String(command).slice(0, 40);
  return [name, folder].filter(Boolean).join(' · ');
}

const element = (tag, className = '', text = '') => Object.assign(document.createElement(tag), { className, textContent: text });

// Delay pointer activation so a double click can insert a task without opening the list.
const singleClickDelayMs = 250;
const loading = '正在读取…';
const durableStatus = {
  accepted: '已登记', starting: '启动中', running: '运行中', stopping: '正在结束',
  completed: '已完成', failed: '失败', stopped: '已停止', interrupted: '已中断', unknown: '状态未知',
};
const durableKind = { render: '渲染', preview: '预览', job: '任务' };
const taskKey = task => JSON.stringify([task.owner?.profileId, task.owner?.sessionId, task.toolCallId]);
const inProgress = task => !task.durable || ['accepted', 'starting', 'running', 'stopping'].includes(task.status);

function taskRow(task, request, output = element('pre')) {
  const row = element('div', 'background-task-row');
  output.setAttribute('role', 'status');
  const command = task.command || '';
  const name = command && command === task.title ? describeCommand(command) : task.title;
  const port = commandPort(command);
  const label = element('span', '', [name, port].filter(Boolean).join(' · '));
  // The command is only a hint: enough to recognise it, never a block in the panel.
  label.title = command.length > 160 ? `${command.slice(0, 160)}…` : command;
  const info = element('div', 'background-task-info');
  info.append(label);
  row.append(info);
  if (task.durable) {
    const result = task.exitCode > 0 ? `退出码 ${task.exitCode}` : task.status === 'failed' ? task.signal : '';
    info.append(element('small', 'settings-note', [task.source, durableKind[task.kind], durableStatus[task.status], result, task.environment].filter(Boolean).join(' · ')));
  }
  for (const [action, hint, icon] of [['output', '查看输出', 'terminal'], ['stop', '结束', 'square']]) {
    if (!task.actions.includes(action)) continue;
    const button = element('button', 'text-button background-task-action');
    button.type = 'button';
    button.title = hint;
    button.setAttribute('aria-label', hint);
    button.innerHTML = `<svg class="lucide" aria-hidden="true"><use href="/icons.svg#${icon}"></use></svg>`;
    button.onclick = async () => {
      button.disabled = true;
      try {
        const result = await request(action, task.toolCallId);
        if (action === 'output') {
          output.textContent = result.output || '暂无输出';
          output.scrollTop = output.scrollHeight;
        }
      } catch (error) { output.textContent = error.message; }
      finally { button.disabled = false; }
    };
    row.append(button);
  }
  if (!task.actions.length) info.append(element('small', 'settings-note', '此 CLI 不支持查看或结束'));
  row.append(output);
  return row;
}

export function createBackgroundTasksView(onModelLock = () => {}, insertBackgroundTask = () => {}) {
  let scope, revision, connectionStatus, tasks = [], dialog, refreshRequest, boundTrigger, refreshTimer;
  let listStatus = '', pendingClick;

  function cancelClick() {
    pendingClick?.abort();
    pendingClick = undefined;
  }

  function bindTrigger(trigger) {
    // Preserve the editor selection through both presses of a double click.
    trigger.setAttribute('aria-expanded', 'false');
    trigger.onmousedown = event => { if (event.button === 0) event.preventDefault(); };
    trigger.ondblclick = () => {
      cancelClick();
      dialog?.close();
      insertBackgroundTask();
    };
    trigger.onclick = event => {
      cancelClick();
      if (!event.detail) return openPanel(trigger);
      if (event.detail > 1) return;
      // A dismissed click must not open a panel after focus has moved away.
      pendingClick = new AbortController();
      const { signal } = pendingClick;
      const timer = setTimeout(() => {
        cancelClick();
        openPanel(trigger);
      }, singleClickDelayMs);
      signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
      document.addEventListener('pointerdown', cancelClick, { signal, capture: true });
      document.addEventListener('keydown', cancelClick, { signal, capture: true });
    };
  }

  function request(target, action, toolCallId, taskOwner, signal) {
    return api(`/api/instances/${encodeURIComponent(target.profileId)}/background-task`, 'POST',
      { sessionId: target.sessionId, action, toolCallId, taskOwner }, { retry: false, timeout: 12000, signal });
  }

  function draw(trigger) {
    const locked = tasks.some(task => !task.owner && task.toolCallId?.startsWith('claude-background:'));
    onModelLock(locked ? scope : null);
    const active = tasks.filter(inProgress).length;
    trigger.querySelector('span').textContent = active ? String(active) : '';
    const status = listStatus || (active ? `后台任务 ${active} 个进行中` : tasks.length ? '后台任务已全部结束' : '暂无后台任务');
    trigger.title = status + '\n单击查看进行中的后台任务，双击添加到输入框';
    trigger.setAttribute('aria-label', status);
    dialog?.sync(tasks, listStatus);
  }

  function scheduleRefresh(trigger) {
    clearTimeout(refreshTimer);
    if (scope && (dialog || tasks.some(task => inProgress(task) || task.status === 'unknown'))) {
      refreshTimer = setTimeout(() => { if (!refreshRequest) void refresh(trigger, true); }, 3000);
    }
  }

  async function refresh(trigger, quiet = false) {
    clearTimeout(refreshTimer);
    refreshRequest?.abort();
    refreshRequest = undefined;
    const target = scope;
    if (!target) return;
    const controller = refreshRequest = new AbortController();
    if (!quiet) {
      listStatus = tasks.length ? '' : loading;
      draw(trigger);
    }
    try {
      const query = new URLSearchParams({ sessionId: target.sessionId });
      const result = await api(`/api/instances/${encodeURIComponent(target.profileId)}/background-task?${query}`,
        'GET', undefined, { retry: false, timeout: 4000, signal: controller.signal });
      if (controller.signal.aborted) return;
      tasks = result.tasks;
      listStatus = '';
      draw(trigger);
    } catch {
      if (controller.signal.aborted) return;
      listStatus = '后台任务读取失败，请重新打开';
      draw(trigger);
    } finally {
      if (refreshRequest === controller) {
        refreshRequest = undefined;
        scheduleRefresh(trigger);
      }
    }
  }

  // A light popover next to the button; the list scrolls when long, so no modal is needed.
  function openPanel(trigger) {
    if (dialog) return dialog.close();
    const target = scope;
    const modal = element('div', 'background-task-popover');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-label', '后台任务');
    const content = element('div', 'background-task-list');
    modal.append(content);
    const dismissOutside = event => { if (!modal.contains(event.target) && !trigger.contains(event.target)) view.close(); };
    const dismissKey = event => { if (event.key === 'Escape') { view.close(); trigger.focus(); } };
    const rows = new Map(), controller = new AbortController();
    const status = element('p', 'settings-note');
    status.setAttribute('role', 'status');
    content.append(status);
    const view = {
      close() {
        dialog = null;
        trigger.setAttribute('aria-expanded', 'false');
        controller.abort();
        document.removeEventListener('pointerdown', dismissOutside, true);
        document.removeEventListener('keydown', dismissKey, true);
        window.removeEventListener('resize', view.close);
        dismissModal(modal);
        scheduleRefresh(trigger);
      },
      sync(next, message) {
        // Keep output readable if a task finishes while this panel is open.
        next = next.filter(task => inProgress(task) || rows.get(taskKey(task))?.viewingOutput);
        const ids = new Set(next.map(taskKey));
        for (const [id, entry] of rows) {
          if (!ids.has(id)) {
            if (entry.row.contains(document.activeElement)) trigger.focus();
            entry.row.remove();
            rows.delete(id);
          }
        }
        for (const task of next) {
          const signature = JSON.stringify(task);
          const key = taskKey(task), current = rows.get(key);
          if (current?.signature === signature) continue;
          const row = taskRow(task, async (action, id) => {
            if (action === 'output') rows.get(key).viewingOutput = true;
            const result = await request(target, action, id, task.owner, controller.signal);
            if (action === 'stop' && scope === target) void refresh(trigger);
            return result;
          }, current?.row.querySelector('pre'));
          if (current) {
            if (current.row.contains(document.activeElement)) trigger.focus();
            current.row.replaceWith(row);
          }
          else content.append(row);
          rows.set(key, { row, signature, viewingOutput: current?.viewingOutput });
        }
        const text = message || (next.length ? '' : '暂无后台任务');
        if (status.textContent !== text) status.textContent = text;
        status.hidden = !text;
      },
    };
    dialog = view;
    trigger.setAttribute('aria-expanded', 'true');
    document.body.append(modal);
    view.sync(tasks, listStatus);
    const box = trigger.getBoundingClientRect(), width = modal.offsetWidth;
    modal.style.left = `${Math.max(12, Math.min(innerWidth - width - 12, box.left + box.width / 2 - width / 2))}px`;
    modal.style.bottom = `${innerHeight - box.top + 8}px`;
    document.addEventListener('pointerdown', dismissOutside, true);
    document.addEventListener('keydown', dismissKey, true);
    window.addEventListener('resize', view.close);
    if (target && !refreshRequest) void refresh(trigger);
  }

  return (profile, nextRevision) => {
    const trigger = globalThis.document?.querySelector('#background-tasks');
    if (!trigger) return;
    const sessionId = profile?.sessionId || undefined;
    const changed = scope?.profileId !== (sessionId ? profile.id : undefined) || scope?.sessionId !== sessionId;
    const rebound = trigger !== boundTrigger;
    if (rebound) {
      if (boundTrigger) boundTrigger.onclick = boundTrigger.ondblclick = boundTrigger.onmousedown = null;
      boundTrigger = trigger;
      bindTrigger(trigger);
    }
    if (!changed && !rebound && revision === nextRevision && connectionStatus === profile?.status) return;
    revision = nextRevision;
    connectionStatus = profile?.status;
    if (changed || rebound) {
      cancelClick();
      dialog?.close();
    }
    if (changed) {
      refreshRequest?.abort();
      scope = sessionId ? { profileId: profile.id, sessionId } : undefined;
      tasks = [];
      listStatus = '';
    }
    draw(trigger);
    void refresh(trigger);
  };
}
