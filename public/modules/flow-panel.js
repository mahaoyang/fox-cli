import { latestFlow, normalizeFlow } from './flow-data.js';

const sample = { title: '任务流程', nodes: [
  { id: 'a', title: '理解需求', summary: '明确范围和验收条件', status: 'done' },
  { id: 'b', title: '实现界面', summary: '卡片、布局和交互', status: 'running' },
  { id: 'c', title: '准备验证', summary: '检查关键路径', status: 'pending' },
  { id: 'd', title: '验证并打包', summary: '交付可安装的版本', detail: '检查分支结果后汇合，完成验证再打包。', status: 'pending' }
], edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }, { from: 'b', to: 'd' }, { from: 'c', to: 'd' }] };

export function createFlowPanel() {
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
        const detail = document.createElement('div'); detail.className = 'flow-detail'; detail.textContent = node.detail || node.summary || '暂无补充说明'; card.append(detail);
        card.addEventListener('toggle', () => requestAnimationFrame(lines)); row.append(card);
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
    prompt.value += `${prompt.value ? '\n' : ''}请将当前任务整理成框图，用 fox-flow 代码块输出完整 JSON：${JSON.stringify(sample)}。节点 status 可为 pending/running/done/error，edges 表示依赖，不要循环。后续更新请输出完整图。`;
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
