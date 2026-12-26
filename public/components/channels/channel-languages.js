import { api } from '../../core/api.js';
import { dismissModal, esc } from '../../ui/dom.js';

const labels = { original: '原文字幕', subtitles: '翻译字幕', metadata: '标题与简介翻译' };
const modes = { off: '关闭', existing: '仅使用已有', draft: '允许生成草稿' };

function row(key, rule) {
  const name = labels[key];
  return `<section data-kind="${key}">
    <div class="language-line">
      <b>${name}</b>
      <select aria-label="${name}模式">${Object.entries(modes).map(([value, text]) =>
        `<option value="${value}" ${rule.mode === value ? 'selected' : ''}>${text}</option>`).join('')}</select>
      <label><input type="checkbox" role="switch" data-upload aria-label="允许上传${name}" ${rule.publish ? 'checked' : ''}>允许上传</label>
    </div>
    ${key === 'original' ? '<span class="settings-note">跟随本期音频原语种</span>' :
      `<div class="language-line" data-targets>
        <input type="text" aria-label="${name}目标语言" placeholder="语言代码，如 zh-Hant, en" value="${esc(rule.languages.join(', '))}">
        ${key === 'metadata' ? ['title', 'description'].map(field =>
          `<label><input type="checkbox" data-field="${field}" ${rule.fields.includes(field) ? 'checked' : ''}>${field === 'title' ? '标题' : '简介'}</label>`).join('') : ''}
      </div>`}
  </section>`;
}

function recentPlan(plan, revision) {
  if (!plan) return '';
  const statuses = { pending: '离线预演', succeeded: '已完成', partial: '部分完成', running: '执行中', failed: '失败', unconfirmed: '待核实' };
  return `<details class="language-history">
    <summary>最近任务 #${esc(plan.job)} · ${esc(statuses[plan.status] || plan.status)} · ${plan.actions.length} 项</summary>
    ${plan.revision !== revision ? '<p>设置已变化，请重新预演。</p>' : ''}
    ${plan.actions.map(item => `<p><b>${esc(item.language)} · ${item.field ? (item.field === 'title' ? '标题' : '简介') : esc(labels[item.kind] || '字幕（原语种待核对）')}</b>
      <span>${esc(item.value || item.path)}</span></p>`).join('')}
    ${plan.skipped.length ? `<p>未选择 · ${esc(plan.skipped.join('、'))}</p>` : ''}
    ${plan.blocked.map(text => `<p class="form-error">${esc(text)}</p>`).join('')}
  </details>`;
}

function renderSettings(form, name, episode, { policy, inherited, recent, revision }) {
  form.querySelector('.modal-content').innerHTML = `
      <strong>${episode ? (inherited ? '本期沿用频道设置' : '仅本期') : '频道默认'} · ${esc(name)}</strong>
      <p class="settings-note">只有发布时明确选中的内容才会上传。关闭不会删除已有内容。多个目标语言用逗号分隔。</p>
      ${Object.keys(labels).map(key => row(key, policy[key])).join('')}
      ${recentPlan(recent, revision)}
      <div class="form-error" role="alert" hidden></div>`;
  form.querySelector('[value=inherit]').classList.toggle('hidden', !episode || inherited);
  form.querySelector('[type=submit]').classList.remove('hidden');
  const sections = [...form.querySelectorAll('[data-kind]')];
  for (const section of sections) {
    const mode = section.querySelector('select');
    const upload = section.querySelector('[data-upload]');
    const targets = section.querySelector('[data-targets]');
    mode.onchange = () => {
      const off = mode.value === 'off';
      upload.disabled = off;
      if (off) upload.checked = false;
      if (targets) {
        targets.hidden = off;
        targets.querySelector('input').required = !off;
      }
    };
    mode.onchange();
  }
}

function readPolicy(form) {
  const next = {};
  for (const section of form.querySelectorAll('[data-kind]')) {
    const rule = next[section.dataset.kind] = {
      mode: section.querySelector('select').value,
      publish: section.querySelector('[data-upload]').checked,
    };
    const input = section.querySelector('[type=text]');
    if (input) rule.languages = input.value.split(/[,，\s]+/).filter(Boolean);
    if (section.dataset.kind === 'metadata') {
      rule.fields = [...section.querySelectorAll('[data-field]:checked')].map(el => el.dataset.field);
    }
  }
  return next;
}

export function bindChannelLanguages(parent) {
  let active;

  function close() {
    if (!active) return;
    const { dialog, reads, opener } = active;
    active = null;
    reads.abort();
    parent.inert = false;
    dismissModal(dialog);
    if (opener.isConnected) opener.focus();
  }

  function dismiss() {
    if (!active) return false;
    if (!active.saving) close();
    return true;
  }

  async function open(opener, name) {
    if (active) return;
    const { id, episode } = opener.dataset;
    const url = `/api/channels/${encodeURIComponent(id)}/languages${episode ? '?episode=' + encodeURIComponent(episode) : ''}`;
    const dialog = document.createElement('div');
    dialog.id = 'channel-languages-modal';
    dialog.className = 'modal channel-languages';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', '字幕与翻译');
    dialog.innerHTML = `<div class="modal-backdrop"></div>
      <form class="modal-card">
        <div class="modal-head"><h2>字幕与翻译</h2></div>
        <div class="modal-content" aria-live="polite">正在读取设置…</div>
        <div class="modal-footer">
          <button type="button" class="outline-button hidden" value="inherit">恢复频道设置</button>
          <button type="button" class="secondary-button">取消</button>
          <button type="submit" class="primary-button hidden">${episode ? '仅保存到本期' : '保存频道设置'}</button>
        </div>
      </form>`;
    const form = dialog.querySelector('form');
    const cancel = form.querySelector('.secondary-button');
    const view = { dialog, opener, reads: new AbortController(), saving: false };
    active = view;
    parent.inert = true;
    cancel.onclick = dismiss;
    dialog.querySelector('.modal-backdrop').onclick = dismiss;
    dialog.onkeydown = event => {
      if (event.key !== 'Tab') return;
      const items = [...dialog.querySelectorAll('button, input, select, summary')]
        .filter(el => !el.disabled && el.getClientRects().length);
      event.preventDefault();
      const index = items.indexOf(document.activeElement);
      items.at((index + (event.shiftKey ? -1 : 1)) % items.length)?.focus();
    };
    document.body.append(dialog);
    cancel.focus();

    async function save(policy) {
      if (view.saving || active !== view || !view.revision) return;
      view.saving = true;
      form.inert = true;
      try {
        await api(url, 'PUT', { revision: view.revision, policy });
        if (active === view) close();
      } catch (error) {
        if (active !== view) return;
        view.saving = false;
        form.inert = false;
        const note = form.querySelector('[role=alert]');
        note.textContent = error.message;
        note.hidden = false;
        note.scrollIntoView({ block: 'nearest' });
        cancel.focus();
      }
    }

    form.onsubmit = event => {
      event.preventDefault();
      void save(readPolicy(form));
    };
    form.querySelector('[value=inherit]').onclick = () => save('inherit');
    try {
      const state = await api(url, 'GET', undefined, { signal: view.reads.signal });
      if (active !== view) return;
      renderSettings(form, name, episode, state);
      view.revision = state.revision;
    } catch (error) {
      if (active === view) form.querySelector('.modal-content').textContent = error.message;
    }
  }

  return { open, dismiss, close };
}
