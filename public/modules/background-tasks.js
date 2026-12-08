import { api } from './api.js';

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

function taskRow(task, request) {
  const row = element('div', 'background-task-row'), output = element('pre');
  output.setAttribute('role', 'status');
  const command = task.command || '';
  const name = command && command === task.title ? describeCommand(command) : task.title;
  const port = commandPort(command);
  const label = element('span', '', [name, port].filter(Boolean).join(' · '));
  // The command is only a hint: enough to recognise it, never a block in the panel.
  label.title = command.length > 160 ? `${command.slice(0, 160)}…` : command;
  row.append(label);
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
  if (!task.actions.length) row.append(element('small', 'settings-note', '此 CLI 不支持查看或结束'));
  row.append(output);
  return row;
}

export function createBackgroundTasksView() {
  let scope, revision, tasks = [], dialog, refreshRequest, boundTrigger;
  let listStatus = '';

  function request(target, action, toolCallId, signal) {
    return api(`/api/instances/${encodeURIComponent(target.profileId)}/background-task`, 'POST',
      { sessionId: target.sessionId, action, toolCallId }, { retry: false, timeout: 12000, signal });
  }

  function draw(trigger) {
    trigger.querySelector('span').textContent = tasks.length ? String(tasks.length) : '';
    trigger.title = listStatus || (tasks.length ? `后台任务 ${tasks.length} 个进行中` : '暂无后台任务');
    trigger.setAttribute('aria-label', trigger.title);
    dialog?.sync(tasks, listStatus);
  }

  async function refresh(trigger) {
    refreshRequest?.abort();
    refreshRequest = undefined;
    const target = scope;
    if (!target) return;
    const controller = refreshRequest = new AbortController();
    listStatus = tasks.length ? '' : '正在读取后台任务…';
    draw(trigger);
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
      listStatus = '后台任务读取失败，请重新打开面板重试';
      draw(trigger);
    } finally {
      if (refreshRequest === controller) refreshRequest = undefined;
    }
  }

  function openDialog(trigger) {
    if (dialog) return;
    const target = scope;
    const modal = element('dialog', 'background-task-dialog modal-card');
    modal.setAttribute('aria-label', '后台任务');
    const head = element('div', 'modal-head'), content = element('div', 'modal-content');
    const close = element('button', 'text-button', '关闭');
    close.type = 'button';
    head.append(element('h2', '', '后台任务'), close);
    modal.append(head, content);
    const rows = new Map(), controller = new AbortController();
    const status = element('p', 'settings-note');
    status.setAttribute('role', 'status');
    content.append(status);
    const view = {
      close() {
        dialog = null;
        controller.abort();
        modal.close();
        modal.remove();
      },
      sync(next, message) {
        const ids = new Set(next.map(task => task.toolCallId));
        for (const [id, entry] of rows) {
          if (!ids.has(id)) {
            if (entry.row.contains(document.activeElement)) close.focus();
            entry.row.remove();
            rows.delete(id);
          }
        }
        for (const task of next) {
          const signature = JSON.stringify(task);
          const current = rows.get(task.toolCallId);
          if (current?.signature === signature) continue;
          const row = taskRow(task, async (action, id) => {
            const result = await request(target, action, id, controller.signal);
            if (action === 'stop' && scope === target) void refresh(trigger);
            return result;
          });
          if (current) {
            if (current.row.contains(document.activeElement)) close.focus();
            current.row.replaceWith(row);
          }
          else content.append(row);
          rows.set(task.toolCallId, { row, signature });
        }
        const text = message || (next.length ? '' : '暂无后台任务');
        if (status.textContent !== text) status.textContent = text;
        status.hidden = !text;
      },
    };
    dialog = view;
    close.onclick = view.close;
    modal.oncancel = event => { event.preventDefault(); view.close(); };
    modal.onclick = event => { if (event.target === modal) view.close(); };
    document.body.append(modal);
    view.sync(tasks, listStatus);
    modal.showModal();
    close.focus();
    if (listStatus && !refreshRequest) void refresh(trigger);
  }

  return (profile, nextRevision) => {
    const trigger = globalThis.document?.querySelector('#background-tasks');
    if (!trigger) return;
    const sessionId = profile?.status === 'running' ? profile.sessionId || undefined : undefined;
    const changed = scope?.profileId !== (sessionId ? profile.id : undefined) || scope?.sessionId !== sessionId;
    const rebound = trigger !== boundTrigger;
    if (rebound) {
      boundTrigger = trigger;
      trigger.onclick = () => openDialog(trigger);
    }
    if (!changed && !rebound && revision === nextRevision) return;
    revision = nextRevision;
    if (changed) {
      refreshRequest?.abort();
      dialog?.close();
      scope = sessionId ? { profileId: profile.id, sessionId } : undefined;
      tasks = [];
      listStatus = '';
    }
    draw(trigger);
    void refresh(trigger);
  };
}
