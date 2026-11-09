import { api } from './api.js';
import { renderMarkdown } from '../output.js';
import { latestFlow, normalizeFlow } from './flow-data.js';

const sample = { title: '任务流程', nodes: [
  { id: 'a', title: '理解需求', summary: '明确范围和验收条件', status: 'done' },
  { id: 'b', title: '实现界面', summary: '卡片、布局和交互', status: 'running' },
  { id: 'c', title: '准备验证', summary: '检查关键路径', status: 'pending' },
  { id: 'd', title: '验证并打包', summary: '交付可安装的版本', detail: '检查分支结果后汇合，完成验证再打包。', status: 'pending' }
], edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }, { from: 'b', to: 'd' }, { from: 'c', to: 'd' }] };

export function createFlowPanel({ selected = () => null } = {}) {
  const body = document.querySelector('.chat-body'), toggle = document.querySelector('#flow-toggle');
  const panel = document.createElement('aside');
  panel.className = 'flow-panel hidden'; panel.setAttribute('aria-label', '会话框图');
  panel.innerHTML = '<header><b>框图</b><button type="button" class="tool-button" data-close aria-label="收起框图">收起</button></header><div class="flow-actions"><button type="button" class="tool-button" data-example>示例</button><button type="button" class="tool-button" data-import>导入 JSON</button><button type="button" class="tool-button" data-instruction>生成指令</button></div><p class="flow-note" role="status"></p><div class="flow-scroll"><div class="flow-canvas"></div></div>';
  body.append(panel);
  const canvas = panel.querySelector('.flow-canvas'), note = panel.querySelector('.flow-note');
  let owner = '', record = { graph: null, open: false, dismissed: false, source: '' }, signature = '';
  const records = new Map();
  const storageKey = key => `fox-flow:${key}`;
  function save() { if (owner) { try { sessionStorage.setItem(storageKey(owner), JSON.stringify(record)); } catch {} } }
  function visibility() {
    const open = !!record?.open;
    if (!open) panel.querySelectorAll('video,audio').forEach(media => media.pause());
    panel.classList.toggle('hidden', !open); body.classList.toggle('flow-open', open);
    toggle.setAttribute('aria-expanded', String(open));
  }
  function lines() {
    const svg = canvas.querySelector('svg'); if (!svg) return;
    svg.replaceChildren();
    const rows = [...canvas.querySelectorAll('.flow-row')];
    svg.setAttribute('width', Math.max(canvas.clientWidth, ...rows.map(row => row.scrollWidth)));
    svg.setAttribute('height', canvas.clientHeight);
    const box = canvas.getBoundingClientRect();
    const ns = 'http://www.w3.org/2000/svg';
    for (const edge of record.graph.edges) {
      const from = [...canvas.querySelectorAll('.flow-card')].find(el => el.dataset.id === edge.from).getBoundingClientRect();
      const to = [...canvas.querySelectorAll('.flow-card')].find(el => el.dataset.id === edge.to).getBoundingClientRect();
      const x1 = from.x + from.width / 2 - box.x, y1 = from.bottom - box.y + 2;
      const x2 = to.x + to.width / 2 - box.x, y2 = to.top - box.y - 5, mid = (y1 + y2) / 2;
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', `M${x1} ${y1}V${mid}H${x2}V${y2}m-3 -4 3 4 3 -4`); svg.append(path);
      if (edge.label) {
        const label = document.createElementNS(ns, 'text'); label.setAttribute('x', (x1 + x2) / 2 + 5); label.setAttribute('y', mid - 5); label.textContent = edge.label; svg.append(label);
      }
    }
  }
  function render() {
    visibility();
    const next = JSON.stringify(record.graph);
    if (next === signature) { requestAnimationFrame(lines); return; }
    signature = next;
    const scroll = panel.querySelector('.flow-scroll'), position = scroll.scrollTop;
    const expanded = new Set([...canvas.querySelectorAll('details[open]')].map(el => el.dataset.id));
    canvas.replaceChildren();
    if (!record.graph) { note.textContent = '等待框图。可先查看示例，或导入 JSON。'; return; }
    note.textContent = record.graph.title;
    canvas.append(document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
    for (let rank = 0; rank <= Math.max(...record.graph.levels); rank++) {
      const row = document.createElement('div'); row.className = 'flow-row';
      record.graph.nodes.forEach((node, index) => {
        if (record.graph.levels[index] !== rank) return;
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
          entry.append(label, path, open, preview, content); detail.append(entry);
        }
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
  panel.querySelector('[data-close]').onclick = () => { record.open = false; record.dismissed = true; save(); visibility(); };
  panel.querySelector('[data-example]').onclick = () => accept(normalizeFlow(sample));
  const input = document.createElement('input'); input.type = 'file'; input.accept = '.json,application/json'; input.hidden = true; panel.append(input);
  panel.querySelector('[data-import]').onclick = () => input.click();
  input.onchange = async () => {
    const target = record, key = owner;
    try {
      const file = input.files[0]; if (!file) return;
      if (file.size > 256000) throw new Error('文件不能超过 256 KB');
      const graph = normalizeFlow(JSON.parse(await file.text()));
      if (key === owner && target === record) accept(graph);
    } catch (error) { note.textContent = `导入失败：${error.message}`; }
    input.value = '';
  };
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
    const graph = latestFlow(messages);
    if (graph && JSON.stringify(graph) !== record.source) { record.source = JSON.stringify(graph); accept(graph, true); }
  } };
}
