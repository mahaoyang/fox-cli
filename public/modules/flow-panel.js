import { citeToken, citePattern, readCites } from './flow-cites.js';
import { api } from './api.js';
import { renderMarkdown } from '../output.js';
import { latestFlow, normalizeFlow } from './flow-data.js';
import { positionHoverCard } from './hover-cards.js';

export function createFlowPanel({ selected = () => null } = {}) {
  const body = document.querySelector('.chat-body'), toggle = document.querySelector('#flow-toggle');
  const panel = document.createElement('aside');
  panel.className = 'flow-panel hidden'; panel.setAttribute('aria-label', '会话框图');
  panel.innerHTML = '<header><b>框图</b><button type="button" class="tool-button" data-instruction>生成指令</button></header><p class="flow-note" role="status"></p><div class="flow-scroll"><div class="flow-canvas"></div></div>';
  const workspace = document.createElement('div'); workspace.className = 'workspace-bento';
  body.append(workspace); workspace.append(panel);
  const queue = body.querySelector('.prompt-queue'); if (queue) workspace.append(queue);
  const canvas = panel.querySelector('.flow-canvas'), note = panel.querySelector('.flow-note');
  let owner = '', record = { graph: null, open: false, dismissed: false, source: '' }, signature = '';
  const citeHover = document.createElement('section'); citeHover.className = 'hover-card flow-cite-hover hidden'; citeHover.setAttribute('role', 'dialog'); citeHover.setAttribute('aria-label', '编辑框图修改'); document.body.append(citeHover);
  const displayedGraph = () => record.graph;
  const records = new Map();
  const storageKey = key => `fox-flow:${key}`;
  let citeHoverAnchor = null, citeHoverTimer;
  function save() { if (owner) { try { sessionStorage.setItem(storageKey(owner), JSON.stringify(record)); } catch {} } }
  function visibility() {
    const open = !!record?.open;
    if (!open) panel.querySelectorAll('video,audio').forEach(media => media.pause());
    panel.classList.toggle('hidden', !open); body.classList.toggle('flow-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    if (open) body.dispatchEvent(new Event('workspace-open'));
  }
  function lines() {
    const svg = canvas.querySelector('svg'); if (!svg) return;
    svg.replaceChildren();
    const rows = [...canvas.querySelectorAll('.flow-row')];
    svg.setAttribute('width', Math.max(canvas.clientWidth, ...rows.map(row => row.scrollWidth)));
    svg.setAttribute('height', canvas.clientHeight);
    const box = canvas.getBoundingClientRect();
    const ns = 'http://www.w3.org/2000/svg';
    for (const edge of displayedGraph().edges) {
      const from = [...canvas.querySelectorAll('.flow-card')].find(el => el.dataset.id === edge.from).getBoundingClientRect();
      const to = [...canvas.querySelectorAll('.flow-card')].find(el => el.dataset.id === edge.to).getBoundingClientRect();
      const x1 = from.x + from.width / 2 - box.x, y1 = from.bottom - box.y + 2;
      const x2 = to.x + to.width / 2 - box.x, y2 = to.top - box.y - 5, mid = (y1 + y2) / 2;
      const path = document.createElementNS(ns, 'path');
      const direction = Math.sign(x2 - x1);
      const radius = Math.min(14, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2);
      const route = direction && y2 > y1
        ? `M${x1} ${y1}V${mid - radius}Q${x1} ${mid} ${x1 + direction * radius} ${mid}H${x2 - direction * radius}Q${x2} ${mid} ${x2} ${mid + radius}V${y2}`
        : `M${x1} ${y1}V${mid}H${x2}V${y2}`;
      path.setAttribute('d', `${route}m-3 -4 3 4 3 -4`); svg.append(path);
      if (edge.label) {
        const label = document.createElementNS(ns, 'text'); label.setAttribute('x', (x1 + x2) / 2 + 5); label.setAttribute('y', mid - 5); label.textContent = edge.label; svg.append(label);
      }
    }
  }
  function render() {
    visibility();
    const next = JSON.stringify(displayedGraph());
    if (next === signature) { requestAnimationFrame(lines); return; }
    signature = next;
    const scroll = panel.querySelector('.flow-scroll'), position = scroll.scrollTop;
    const expanded = new Set([...canvas.querySelectorAll('details[open]')].map(el => el.dataset.id));
    canvas.replaceChildren();
    if (!displayedGraph()) { note.textContent = '可生成框图，或从对话记录中打开。'; return; }
    panel.querySelector('header b').textContent = displayedGraph().title;
    note.textContent = '';
    canvas.append(document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
    for (let rank = 0; rank <= Math.max(...displayedGraph().levels); rank++) {
      const row = document.createElement('div'); row.className = 'flow-row';
      displayedGraph().nodes.forEach((node, index) => {
        if (displayedGraph().levels[index] !== rank) return;
        const card = document.createElement('details'); card.className = 'flow-card'; card.dataset.id = node.id; card.dataset.status = node.status; card.open = expanded.has(node.id);
        const heading = document.createElement('summary'), title = document.createElement('strong'), status = document.createElement('small');
        title.textContent = node.title; status.textContent = ({ pending: '待开始', running: '进行中', done: '完成', error: '异常' })[node.status];
        heading.append(title, status); card.append(heading);
        const summary = document.createElement('p'); summary.className = 'flow-summary'; summary.textContent = node.summary; heading.append(summary);
        const detail = document.createElement('div'); detail.className = 'flow-detail';
        detail.innerHTML = renderMarkdown(node.detail || node.summary || '暂无补充说明');
        for (const artifact of node.artifacts) {
          const entry = document.createElement('div'); entry.className = 'flow-artifact';
          const label = document.createElement('b'); label.textContent = artifact.label;
          const path = document.createElement('div'); path.className = 'flow-artifact-path'; path.textContent = artifact.path;
          const open = document.createElement('button'); open.type = 'button'; open.className = 'tool-button'; open.textContent = artifact.kind === 'directory' ? '打开目录' : '打开位置'; open.dataset.localPath = artifact.path;
          const preview = document.createElement('button'); preview.type = 'button'; preview.className = 'tool-button'; preview.textContent = '预览'; preview.hidden = artifact.kind === 'directory';
          const content = document.createElement('div'); content.className = 'flow-artifact-preview'; content.hidden = true;
          preview.onclick = async () => {
            if (!content.hidden) { content.hidden = true; content.querySelectorAll('video,audio').forEach(media => media.pause()); return; }
            content.hidden = false;
            if (content.childNodes.length) return;
            const item = selected(), context = owner;
            if (!item?.sessionId) { content.textContent = '请先选择会话'; return; }
            const url = `/api/instances/${encodeURIComponent(item.id)}/files?sessionId=${encodeURIComponent(item.sessionId)}&preview=${encodeURIComponent('⟦路径:' + encodeURIComponent(artifact.path) + '⟧')}`;
            preview.disabled = true;
            try {
              const data = await api(url);
              if (owner !== context || !content.isConnected) return;
              if (data.kind === 'image') {
                const image = document.createElement('img'); image.alt = artifact.label; image.onerror = () => { content.textContent = '图片无法预览，可打开位置查看。'; }; image.src = `data:${data.mime};base64,${data.data}`; content.append(image);
              } else if (data.kind === 'text') {
                const text = document.createElement('pre'); text.textContent = data.text + (data.truncated ? '\n…仅显示开头片段' : ''); content.append(text);
              } else if (['video', 'audio'].includes(data.kind)) {
                const media = document.createElement(data.kind); media.controls = true; media.preload = 'metadata'; media.src = url + '&media=1';
                media.onerror = () => { content.textContent = '媒体无法播放，可打开位置使用本地播放器。'; }; content.append(media);
              } else content.textContent = '文件不存在或暂不支持预览，可尝试打开位置。';
            } catch (error) { if (content.isConnected) content.textContent = `预览失败：${error.message}。可打开位置查看。`; }
            finally { preview.disabled = false; requestAnimationFrame(lines); }
          };
          entry.append(label, path, open, preview, citeButton(entry, node, artifact, content), content); detail.append(entry);
        }
        detail.prepend(citeButton(detail, node));
        card.append(detail);
        card.addEventListener('toggle', () => { if (!card.open) card.querySelectorAll('video,audio').forEach(media => media.pause()); requestAnimationFrame(lines); }); row.append(card);
      }); canvas.append(row);
    }
    scroll.scrollTop = position; requestAnimationFrame(lines);
  }
  function accept(graph, automatic = false) {
    record.graph = graph;
    if (!automatic || !record.dismissed) record.open = true;
    save(); render();
  }
  toggle.addEventListener('click', () => { record.open = !record.open; record.dismissed = !record.open; save(); render(); });
  function attach() {
    const prompt = document.querySelector('#prompt-input');
    const items = (record.cites || []).filter(item => item.instruction.trim());
    const clean = prompt.value.replace(citePattern, '');
    prompt.value = clean + (items.length ? citeToken({ title: record.graph?.title, items }) : '');
    prompt.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function scheduleCiteClose() { clearTimeout(citeHoverTimer); citeHoverTimer = setTimeout(() => { if (!citeHover.contains(document.activeElement)) closeCiteHover(); }, 220); }
  function closeCiteHover() { clearTimeout(citeHoverTimer); citeHover.classList.add('hidden'); citeHover.replaceChildren(); citeHoverAnchor = null; }
  function updateCiteToken() {
    const prompt = document.querySelector('#prompt-input');
    const items = record.cites || [];
    const oldToken = citeHoverAnchor?.dataset.token;
    if (!prompt || !oldToken) return closeCiteHover();
    if (!items.length) {
      prompt.value = prompt.value.replace(oldToken, '');
    } else {
      const token = citeToken({ title: record.graph?.title, items });
      prompt.value = prompt.value.replace(oldToken, token);
    }
    prompt.dispatchEvent(new Event('input', { bubbles: true })); save();
    if (!items.length) closeCiteHover();
    else {
      const token = citeToken({ title: record.graph?.title, items });
      citeHoverAnchor = [...prompt.querySelectorAll('.prompt-file')].find(chip => chip.dataset.token === token) || citeHoverAnchor;
      if (citeHoverAnchor?.isConnected) positionHoverCard(citeHover, citeHoverAnchor);
    }
  }
  function renderCiteHover(anchor) {
    const token = anchor.dataset.token;
    let data; try { data = readCites(token.slice(6, -1)); } catch { return closeCiteHover(); }
    record.cites = structuredClone(data.items);
    citeHoverAnchor = anchor; citeHover.replaceChildren();
    const header = document.createElement('header'), title = document.createElement('b'), count = document.createElement('small');
    title.textContent = '框图修改'; count.textContent = `${data.items.length} 条`;
    const close = document.createElement('button'); close.type = 'button'; close.className = 'tool-button'; close.textContent = '×'; close.setAttribute('aria-label', '关闭修改编辑'); close.onclick = closeCiteHover;
    header.append(title, count, close); citeHover.append(header);
    const list = document.createElement('div'); list.className = 'flow-cite-list'; citeHover.append(list);
    const groups = new Map();
    data.items.forEach((item, index) => {
      const key = JSON.stringify([item.graph, item.nodeId]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ item, index });
    });
    for (const entries of groups.values()) {
      const group = document.createElement('section'); group.className = 'flow-cite-group';
      const groupTitle = document.createElement('b'); groupTitle.className = 'flow-cite-group-title';
      groupTitle.textContent = entries.find(entry => !entry.item.path)?.item.label || displayedGraph()?.nodes.find(node => node.id === entries[0].item.nodeId)?.title || entries[0].item.label;
      group.append(groupTitle);
      for (const { item, index } of [...entries.filter(entry => !entry.item.path), ...entries.filter(entry => entry.item.path)]) {
        const row = document.createElement('div'), label = document.createElement('small'), edit = document.createElement('textarea'), remove = document.createElement('button');
        row.className = 'flow-cite-item' + (item.path ? ' flow-cite-child' : '');
        label.textContent = item.path ? item.label : '整体修改';
        if (item.seconds !== undefined) label.textContent += ` · ${item.seconds.toFixed(2)} 秒`;
        if (item.line) label.textContent += ` · 第 ${item.line} 行`;
        label.title = item.path || '';
        edit.value = item.instruction; edit.rows = 1; edit.placeholder = '描述需要怎么修改…'; edit.setAttribute('aria-label', `${label.textContent}：修改要求`);
        const resize = () => { edit.style.height = 'auto'; edit.style.height = `${edit.scrollHeight}px`; };
        edit.addEventListener('input', resize);
        edit.onchange = () => { data.items[index].instruction = edit.value; record.cites = data.items; record.sent = ''; updateCiteToken(); };
        remove.type = 'button'; remove.textContent = '×'; remove.className = 'tool-button flow-cite-remove'; remove.setAttribute('aria-label', '删除修改');
        remove.onclick = () => { data.items.splice(index, 1); record.cites = data.items; record.sent = ''; updateCiteToken(); if (record.cites.length && citeHoverAnchor?.isConnected) renderCiteHover(citeHoverAnchor); };
        row.append(label, edit, remove); group.append(row);
      }
      list.append(group);
    }
    citeHover.classList.remove('hidden');
    citeHover.querySelectorAll('textarea').forEach(edit => { edit.style.height = 'auto'; edit.style.height = `${edit.scrollHeight}px`; });
    positionHoverCard(citeHover, anchor);
  }
  document.addEventListener('pointerover', event => {
    const chip = event.target.closest?.('.prompt-file[data-token^="⟦框图修改:"]');
    if (!chip) { if (citeHover.contains(event.target)) clearTimeout(citeHoverTimer); return; }
    clearTimeout(citeHoverTimer); citeHoverTimer = setTimeout(() => renderCiteHover(chip), 250);
  });
  document.addEventListener('pointerout', event => {
    if (!citeHoverAnchor) return;
    if (citeHoverAnchor.contains(event.relatedTarget) || citeHover.contains(event.relatedTarget)) return;
    scheduleCiteClose();
  });
  document.querySelector('#prompt-input').addEventListener('input', event => {
    if (event.isComposing) return;
    const prompt = event.currentTarget;
    const token = [...prompt.value.matchAll(citePattern)][0]?.[0];
    if (!token && record.cites?.length) { record.cites = []; record.sent = ''; save(); closeCiteHover(); }
  });
  citeHover.addEventListener('pointerover', () => clearTimeout(citeHoverTimer));
  citeHover.addEventListener('pointerout', event => { if (!citeHover.contains(event.relatedTarget) && !citeHoverAnchor?.contains(event.relatedTarget)) scheduleCiteClose(); });
  citeHover.addEventListener('focusout', scheduleCiteClose);
  citeHover.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); closeCiteHover(); } });
  function citeButton(target, node, artifact, content) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'tool-button'; button.textContent = '批注';
    button.onclick = event => {
      event.stopPropagation();
      target.querySelector(':scope > .flow-cite-editor')?.remove();
      const locator = { graph: displayedGraph()?.title, nodeId: node?.id, label: artifact?.label || node?.title || displayedGraph()?.title, path: artifact?.path, kind: artifact?.kind };
      const media = content?.querySelector('video,audio'); if (media) locator.seconds = media.currentTime;
      const selection = window.getSelection();
      const pre = content?.querySelector('pre');
      if (pre && selection?.rangeCount && pre.contains(selection.anchorNode) && pre.contains(selection.focusNode) && !selection.isCollapsed) {
        locator.quote = selection.toString(); const range = selection.getRangeAt(0).cloneRange(); range.selectNodeContents(pre); range.setEnd(selection.getRangeAt(0).startContainer, selection.getRangeAt(0).startOffset); locator.line = range.toString().split('\n').length;
      }
      const form = document.createElement('div'); form.className = 'flow-cite-editor';
      const hint = document.createElement('small'); hint.textContent = locator.label + (media ? ` · ${locator.seconds.toFixed(2)} 秒` : '') + (locator.line ? ` · 第 ${locator.line} 行` : '');
      const input = document.createElement('textarea'); input.maxLength = 2000; input.placeholder = '告诉 AI 这里怎么改'; input.setAttribute('aria-label', '批注修改要求');
      const add = document.createElement('button'); add.className = 'tool-button'; add.textContent = '加入修改';
      const cancel = document.createElement('button'); cancel.className = 'tool-button'; cancel.textContent = '取消'; cancel.onclick = () => form.remove();
      add.onclick = () => { if (!input.value.trim()) { input.focus(); return; } if ((record.cites || []).length >= 100) return; if (record.sent === JSON.stringify(record.cites)) record.cites = []; (record.cites ||= []).push({ ...locator, instruction: input.value.trim() }); save(); attach(); form.remove(); button.textContent = '继续批注'; requestAnimationFrame(lines); };
      form.append(hint, input, cancel, add); target.append(form); input.focus(); requestAnimationFrame(lines);
    };
    return button;
  }
  document.addEventListener('click', event => {
    const history = event.target.closest('[data-flow-json]');
    if (history) { try { record.dismissed = false; accept(normalizeFlow(JSON.parse(history.dataset.flowJson))); } catch (error) { note.textContent = error.message; } }
    const chip = event.target.closest('.prompt-file');
    if (chip?.dataset.token?.startsWith('⟦框图修改:')) {
      try { const data = readCites(chip.dataset.token.slice(6, -1)); record.cites = structuredClone(data.items); record.open = true; save(); render(); } catch {}
    }
  });
  panel.querySelector('[data-instruction]').onclick = () => {
    const prompt = document.querySelector('#prompt-input');
    prompt.value += `${prompt.value ? '\n' : ''}请根据当前会话的实际任务、进度和交付结果生成框图，必须使用 fox-flow 围栏代码块输出完整 JSON，不要把示例步骤或状态当成当前任务。格式：{"title":"实际任务名称","nodes":[{"id":"唯一标识","title":"实际步骤","summary":"简短进度","detail":"展开说明，支持 Markdown","status":"done","artifacts":[{"label":"交付文件或目录名称","path":"会话中已确认的本地路径","kind":"file"}]}],"edges":[{"from":"前置节点 id","to":"后续节点 id"}]}。节点 status 只能为 pending/running/done/error，按真实进度填写；edges 表示真实依赖，不要循环，不要为凑顺序编造依赖。将交付物逐项放入对应节点的 artifacts，卡片展开后可打开位置和预览图片、文本、音视频；不能只在 summary 中写“已交付”。保留已知的文件名、完整路径、版本区别和核验信息；多个版本分别列出。多产出时额外保留交付目录作为兜底，目录放入 artifacts 并设置 kind 为 directory；普通文件 kind 为 file。已知目录但个别文件路径不全时，保留目录入口并在 detail 说明，禁止猜测文件名。只使用会话中明确给出的路径，不猜测、不捏造；路径未知时在 detail 说明缺少路径。detail 可用 Markdown 链接补充目录或参考资料。没有交付物时 artifacts 使用空数组。后续更新必须输出完整 fox-flow 图，并保留仍然有效的交付物。`;
    prompt.dispatchEvent(new Event('input', { bubbles: true })); prompt.focus();
    note.textContent = '指令已放入输入框，可编辑后发送。';
  };
  new ResizeObserver(() => requestAnimationFrame(lines)).observe(canvas);
  return { sync(key, messages) {
    if (owner !== key) {
      owner = key; signature = ''; record = records.get(key);
      if (!record) {
        try { record = JSON.parse(sessionStorage.getItem(storageKey(key))); if (record?.graph) record.graph = normalizeFlow(record.graph); } catch { record = null; }
        record ||= { graph: null, open: false, dismissed: false, source: '' }; records.set(key, record);
      }
      render();
    }
    for (const message of messages.filter(message => message.role === 'user')) {
      for (const match of String(message.text || '').matchAll(citePattern)) {
        try { const sent = readCites(match[1]); if (JSON.stringify(sent.items) === JSON.stringify(record.cites)) { record.sent = JSON.stringify(record.cites); save(); } } catch {}
      }
    }
    const graph = latestFlow(messages);
    if (graph && JSON.stringify(graph) !== record.source) { record.source = JSON.stringify(graph); accept(graph, true); }
  } };
}
