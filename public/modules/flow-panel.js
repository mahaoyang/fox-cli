import { draftCites, replaceDraftCites, readCites, citeLocation } from './flow-cites.js';
import { flowExample, flowInstruction } from './flow-panel-content.js';
import { api } from './api.js';
import { createFlowLiveClient } from './flow-live.js';
import { renderMarkdown } from '../output.js';
import { latestFlow, normalizeFlow } from './flow-data.js';
import { positionHoverCard } from './hover-cards.js';

export function createFlowPanel({ selected = () => null } = {}) {
  const body = document.querySelector('.chat-body'),
    toggle = document.querySelector('#flow-toggle');
  const panel = document.createElement('aside');
  panel.className = 'flow-panel hidden';
  panel.setAttribute('aria-label', '会话框图');
  panel.innerHTML =
    '<header><b>框图</b><button type="button" class="tool-button" data-example aria-pressed="false">示例</button><button type="button" class="tool-button" data-instruction>规划指令</button></header><nav class="flow-views"><button class="tool-button" data-view="plan">规划</button><button class="tool-button" data-view="execution">执行</button><button class="tool-button" data-view="qa">QA</button><label><input type="checkbox" data-auto> 空闲时自动响应批注</label></nav><p class="flow-note" role="status"></p><div class="flow-scroll"><div class="flow-canvas"></div></div>';
  const workspace = document.createElement('div');
  workspace.className = 'workspace-bento';
  body.append(workspace);
  workspace.append(panel);
  const queue = body.querySelector('.prompt-queue');
  if (queue) workspace.append(queue);
  const canvas = panel.querySelector('.flow-canvas'),
    note = panel.querySelector('.flow-note');
  const prompt = document.querySelector('#prompt-input');
  let owner = '',
    record = { graph: null, open: false, dismissed: false, source: '' },
    signature = '';
  const citeHover = document.createElement('section');
  citeHover.className = 'hover-card flow-cite-hover hidden';
  citeHover.setAttribute('role', 'dialog');
  citeHover.setAttribute('aria-label', '编辑框图修改');
  document.body.append(citeHover);
  let showingExample = false,
    viewMode = 'plan',
    manualView = false;
  let liveState = null,
    liveOwner = '';
  const live = createFlowLiveClient({
    selected: () => ({ ...selected(), key: owner }),
    receive: receiveLive,
    reportError(error, key) {
      if (owner === key) note.textContent = `实时框图读取失败：${error.message}`;
    }
  });
  function receiveLive(data, key = owner) {
    if (owner !== key || (liveOwner === key && liveState && data.revision < liveState.revision)) return;
    liveOwner = key;
    liveState = data;
    panel.querySelector('[data-auto]').checked = data.autoRespond === true;
    if (data.graph) {
      if (!manualView) {
        const nodes = data.graph.nodes;
        viewMode = nodes.every((n) =>
          ['done', 'skipped', 'cancelled'].includes(n.observation?.status || n.status)
        )
          ? 'qa'
          : nodes.some((n) => ['running', 'error', 'waiting'].includes(n.observation?.status || n.status))
            ? 'execution'
            : 'plan';
      }
      accept(normalizeFlow(data.graph), true);
    }
  }
  panel.querySelectorAll('[data-view]').forEach(
    (button) =>
      (button.onclick = () => {
        manualView = true;
        viewMode = button.dataset.view;
        signature = '';
        render();
      })
  );
  panel.querySelector('[data-auto]').onchange = async (event) => {
    const item = selected(),
      key = owner;
    if (!item?.sessionId) return;
    try {
      await live.settings({ ...item, key }, event.target.checked);
    } catch (error) {
      if (owner === key) {
        note.textContent = error.message;
        event.target.checked = !event.target.checked;
      }
    }
  };
  const displayedGraph = () => (showingExample ? flowExample : record.graph);
  const records = new Map();
  const storageKey = (key) => `fox-flow:${key}`;
  let citeHoverAnchor = null,
    citeHoverTimer,
    attaching = false;
  function save() {
    if (owner) {
      try {
        sessionStorage.setItem(storageKey(owner), JSON.stringify(record));
      } catch {}
    }
  }
  function visibility() {
    const open = !!record?.open;
    if (!open) panel.querySelectorAll('video,audio').forEach((media) => media.pause());
    panel.classList.toggle('hidden', !open);
    body.classList.toggle('flow-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    if (open) body.dispatchEvent(new Event('workspace-open'));
  }
  function lines() {
    const svg = canvas.querySelector('svg');
    if (!svg) return;
    svg.replaceChildren();
    const rows = [...canvas.querySelectorAll('.flow-row')];
    svg.setAttribute('width', Math.max(canvas.clientWidth, ...rows.map((row) => row.scrollWidth)));
    svg.setAttribute('height', canvas.clientHeight);
    const box = canvas.getBoundingClientRect();
    const ns = 'http://www.w3.org/2000/svg';
    for (const edge of displayedGraph().edges) {
      const from = [...canvas.querySelectorAll('.flow-card')]
        .find((el) => el.dataset.id === edge.from)
        .getBoundingClientRect();
      const to = [...canvas.querySelectorAll('.flow-card')]
        .find((el) => el.dataset.id === edge.to)
        .getBoundingClientRect();
      const x1 = from.x + from.width / 2 - box.x,
        y1 = from.bottom - box.y + 2;
      const x2 = to.x + to.width / 2 - box.x,
        y2 = to.top - box.y - 5,
        mid = (y1 + y2) / 2;
      const path = document.createElementNS(ns, 'path');
      const direction = Math.sign(x2 - x1);
      const radius = Math.min(14, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2);
      const route =
        direction && y2 > y1
          ? `M${x1} ${y1}V${mid - radius}Q${x1} ${mid} ${x1 + direction * radius} ${mid}H${x2 - direction * radius}Q${x2} ${mid} ${x2} ${mid + radius}V${y2}`
          : `M${x1} ${y1}V${mid}H${x2}V${y2}`;
      path.setAttribute('d', `${route}m-3 -4 3 4 3 -4`);
      svg.append(path);
      if (edge.label) {
        const label = document.createElementNS(ns, 'text');
        label.setAttribute('x', (x1 + x2) / 2 + 5);
        label.setAttribute('y', mid - 5);
        label.textContent = edge.label;
        svg.append(label);
      }
    }
  }
  function render() {
    visibility();
    const exampleButton = panel.querySelector('[data-example]');
    exampleButton.textContent = showingExample ? '当前' : '示例';
    exampleButton.setAttribute('aria-pressed', String(showingExample));
    panel.querySelector('header b').textContent = displayedGraph()?.title || '框图';
    panel
      .querySelectorAll('[data-view]')
      .forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.view === viewMode)));
    const next = JSON.stringify([displayedGraph(), viewMode, liveState?.events]);
    if (next === signature) {
      requestAnimationFrame(lines);
      return;
    }
    signature = next;
    const scroll = panel.querySelector('.flow-scroll'),
      position = scroll.scrollTop;
    const expanded = new Set([...canvas.querySelectorAll('details[open]')].map((el) => el.dataset.id));
    canvas.replaceChildren();
    if (!displayedGraph()) {
      note.textContent = '先规划出图，再执行监控，最后检查交付物。点击规划指令开始。';
      return;
    }
    panel.querySelector('header b').textContent = displayedGraph().title;
    const lastChange = liveState?.changes?.at(-1);
    note.textContent = liveState?.graph
      ? `${{ plan: '规划：明确目标与完成标准', execution: '执行：实际观测与调整', qa: 'QA：核验产物与局部返工' }[viewMode]} · 版本 ${liveState.revision}${lastChange?.reason ? ` · ${lastChange.reason}` : ''}`
      : '';
    canvas.append(document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
    for (let rank = 0; rank <= Math.max(...displayedGraph().levels); rank++) {
      const row = document.createElement('div');
      row.className = 'flow-row';
      displayedGraph().nodes.forEach((node, index) => {
        if (displayedGraph().levels[index] !== rank) return;
        const card = document.createElement('details');
        card.className = 'flow-card';
        card.dataset.id = node.id;
        card.dataset.status = node.status;
        card.open = expanded.has(node.id);
        const heading = document.createElement('summary'),
          title = document.createElement('strong'),
          status = document.createElement('small');
        title.textContent = node.title;
        status.textContent = {
          pending: '待开始',
          running: '进行中',
          done: '完成',
          error: '异常',
          waiting: '等待',
          skipped: '跳过',
          cancelled: '取消'
        }[node.status];
        if (viewMode === 'execution' && node.observation) {
          const o = node.observation;
          status.textContent = `${o.status}${o.progress == null ? '' : ` · ${o.progress}%`}${o.stale ? ' · 可能过期' : ''}`;
        }
        if (viewMode === 'qa')
          status.textContent = `QA ${node.checks.filter((c) => c.status === 'passed').length}/${node.checks.length} 通过`;
        heading.append(title, status);
        card.append(heading);
        const summary = document.createElement('p');
        summary.className = 'flow-summary';
        summary.textContent = node.summary;
        heading.append(summary);
        const detail = document.createElement('div');
        detail.className = 'flow-detail';
        detail.innerHTML = renderMarkdown(node.detail || node.summary || '暂无补充说明');
        for (const artifact of node.artifacts) {
          const entry = document.createElement('div');
          entry.className = 'flow-artifact';
          entry.dataset.path = artifact.path;
          const label = document.createElement('b');
          label.textContent = artifact.label;
          const path = document.createElement('div');
          path.className = 'flow-artifact-path';
          path.textContent = artifact.path;
          const open = document.createElement('button');
          open.type = 'button';
          open.className = 'tool-button';
          open.textContent = artifact.kind === 'directory' ? '打开目录' : '打开位置';
          open.dataset.localPath = artifact.path;
          const preview = document.createElement('button');
          preview.type = 'button';
          preview.className = 'tool-button';
          preview.textContent = '预览';
          preview.hidden = artifact.kind === 'directory';
          const content = document.createElement('div');
          content.className = 'flow-artifact-preview';
          content.hidden = true;
          preview.onclick = async () => {
            if (!content.hidden) {
              content.hidden = true;
              content.querySelectorAll('video,audio').forEach((media) => media.pause());
              return;
            }
            content.hidden = false;
            if (content.childNodes.length) return;
            const item = selected(),
              context = owner;
            if (!item?.sessionId) {
              content.textContent = '请先选择会话';
              return;
            }
            const url = `/api/instances/${encodeURIComponent(item.id)}/files?sessionId=${encodeURIComponent(item.sessionId)}&preview=${encodeURIComponent('⟦路径:' + encodeURIComponent(artifact.path) + '⟧')}`;
            preview.disabled = true;
            try {
              const data = await api(url);
              if (owner !== context || !content.isConnected) return;
              if (data.kind === 'image') {
                const image = document.createElement('img');
                image.alt = artifact.label;
                image.onerror = () => {
                  content.textContent = '图片无法预览，可打开位置查看。';
                };
                image.src = `data:${data.mime};base64,${data.data}`;
                content.append(image);
              } else if (data.kind === 'text') {
                const text = document.createElement('pre');
                text.textContent = data.text + (data.truncated ? '\n…仅显示开头片段' : '');
                content.append(text);
              } else if (['video', 'audio'].includes(data.kind)) {
                const media = document.createElement(data.kind);
                media.controls = true;
                media.preload = 'metadata';
                media.src = url + '&media=1';
                media.onerror = () => {
                  content.textContent = '媒体无法播放，可打开位置使用本地播放器。';
                };
                content.append(media);
              } else content.textContent = '文件不存在或暂不支持预览，可尝试打开位置。';
            } catch (error) {
              if (content.isConnected) content.textContent = `预览失败：${error.message}。可打开位置查看。`;
            } finally {
              preview.disabled = false;
              requestAnimationFrame(lines);
            }
          };
          entry.append(label, path, open, preview, citeButton(entry, node, artifact, content), content);
          detail.append(entry);
        }
        const facts = document.createElement('section');
        facts.className = 'flow-facts';
        const fact = (text) => {
          const p = document.createElement('p');
          p.textContent = text;
          facts.append(p);
        };
        if (viewMode === 'plan') {
          fact(`目标：${node.plan?.goal || node.summary || '待补充'}`);
          fact(`完成标准：${node.plan?.acceptance || '待补充'}`);
        }
        if (node.observation && viewMode === 'execution') {
          const o = node.observation;
          fact(
            `实际观测：${o.status}${o.progress === null ? '' : ` · ${o.progress}%`} · ${o.message}${o.stale ? ' · 状态可能过期' : ''}`
          );
          if (o.observedAt) fact(`更新时间：${new Date(o.observedAt).toLocaleString()}`);
          if (o.progress !== null) {
            const progress = document.createElement('progress');
            progress.max = 100;
            progress.value = o.progress;
            facts.append(progress);
          }
        }
        if (viewMode === 'qa' || viewMode === 'plan') {
          if (!node.checks?.length) fact('QA：尚未记录检查');
          for (const check of node.checks || [])
            fact(
              `${{ pending: '待检查', passed: '通过', failed: '未通过', unverified: '未验证' }[check.status]} · ${check.title}${check.evidence ? `：${check.evidence}` : ''}`
            );
        }
        for (const e of liveState?.events || [])
          if (e.payload?.nodeId === node.id)
            fact(
              `调整 #${e.seq} · ${{ pending: '已保存，待投递', delivered: '已投递，待处理', processed: 'AI 已确认处理', unconfirmed: '投递结果待确认' }[e.delivery] || e.delivery}：${e.payload.instruction}`
            );
        detail.prepend(facts, citeButton(detail, node));
        if (showingExample)
          detail.querySelectorAll('button').forEach((button) => {
            button.disabled = true;
          });
        card.append(detail);
        card.addEventListener('toggle', () => {
          if (!card.open) card.querySelectorAll('video,audio').forEach((media) => media.pause());
          requestAnimationFrame(lines);
        });
        row.append(card);
      });
      canvas.append(row);
    }
    renderNotes();
    scroll.scrollTop = position;
    requestAnimationFrame(lines);
  }
  function accept(graph, automatic = false) {
    showingExample = false;
    record.graph = graph;
    if (!automatic || !record.dismissed) record.open = true;
    save();
    render();
  }
  toggle.addEventListener('click', () => {
    showingExample = false;
    record.open = !record.open;
    record.dismissed = !record.open;
    save();
    render();
  });
  panel.querySelector('[data-example]').onclick = () => {
    showingExample = !showingExample;
    render();
  };
  function citeTarget(item) {
    if (showingExample || item.graph !== record.graph?.title) return null;
    const card = [...canvas.querySelectorAll('.flow-card')].find((el) => el.dataset.id === item.nodeId);
    if (!card) return null;
    const target = item.path
      ? [...card.querySelectorAll('.flow-artifact')].find((el) => el.dataset.path === item.path)
      : card.querySelector('.flow-detail');
    return target ? { card, target } : null;
  }
  function renderNotes() {
    panel.querySelectorAll('.flow-saved-notes').forEach((el) => el.remove());
    if (showingExample) return;
    for (const item of record.cites || []) {
      const target = citeTarget(item)?.target;
      if (
        !target ||
        [...target.querySelectorAll(':scope > .flow-cite-editor')].some(
          (editor) => editor.dataset.citeId === item.id
        )
      )
        continue;
      let list = target.querySelector(':scope > .flow-saved-notes');
      if (!list) {
        list = document.createElement('div');
        list.className = 'flow-saved-notes';
        target.append(list);
      }
      const entry = document.createElement('button');
      entry.type = 'button';
      entry.className = 'flow-saved-note';
      const text = document.createElement('span');
      text.textContent = item.instruction;
      const location = citeLocation(item);
      if (location) {
        const label = document.createElement('small');
        label.textContent = location;
        entry.append(label);
      }
      entry.append(text);
      entry.onclick = () => editCite(target, item, item);
      list.append(entry);
    }
    requestAnimationFrame(lines);
  }
  function attach() {
    const items = record.cites || [];
    // Input listeners persist and render the composer; do not read back our own write.
    attaching = true;
    try {
      prompt.value = replaceDraftCites(prompt.value, items);
      prompt.dispatchEvent(new Event('input', { bubbles: true }));
    } finally {
      attaching = false;
    }
    renderNotes();
  }
  function scheduleCiteClose() {
    clearTimeout(citeHoverTimer);
    citeHoverTimer = setTimeout(closeCiteHover, 220);
  }
  function closeCiteHover() {
    clearTimeout(citeHoverTimer);
    citeHover.classList.add('hidden');
    citeHover.replaceChildren();
    citeHoverAnchor = null;
  }
  function locateCite(item) {
    showingExample = false;
    record.open = true;
    save();
    render();
    const location = citeTarget(item);
    if (!location) {
      note.textContent = '原批注位置不在当前框图中，请从对话记录打开对应框图。';
      return;
    }
    const { card, target } = location;
    card.open = true;
    editCite(target, item, item);
    target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  function renderCiteHover(anchor) {
    let data;
    try {
      data = readCites(anchor.dataset.token.slice(6, -1));
    } catch {
      return closeCiteHover();
    }
    citeHoverAnchor = anchor;
    citeHover.replaceChildren();
    const text = document.createElement('p');
    text.className = 'flow-cite-excerpt';
    text.textContent = data.items.map((item) => item.instruction).join('；');
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'tool-button';
    edit.textContent = '编辑';
    edit.onclick = () => {
      const item = (record.cites || []).find((item) => item.id === data.items[0].id) || data.items[0];
      closeCiteHover();
      locateCite(item);
    };
    citeHover.append(text, edit);
    citeHover.classList.remove('hidden');
    positionHoverCard(citeHover, anchor);
  }
  document.addEventListener('pointerover', (event) => {
    const chip = event.target.closest?.('.prompt-file[data-token^="⟦框图修改:"]');
    if (!chip) {
      if (citeHover.contains(event.target)) clearTimeout(citeHoverTimer);
      return;
    }
    clearTimeout(citeHoverTimer);
    citeHoverTimer = setTimeout(() => renderCiteHover(chip), 250);
  });
  document.addEventListener('pointerout', (event) => {
    if (!citeHoverAnchor) return;
    if (citeHoverAnchor.contains(event.relatedTarget) || citeHover.contains(event.relatedTarget)) return;
    scheduleCiteClose();
  });
  function reconcileCites(value) {
    if (attaching) return;
    record.cites = draftCites(value);
    save();
    closeCiteHover();
    renderNotes();
  }
  prompt.addEventListener('input', (event) => {
    if (!event.isComposing) reconcileCites(event.currentTarget.value);
  });
  // Storage also reports programmatic draft changes (send/queue), scoped to their owner.
  document.addEventListener('composer-draft-change', (event) => {
    if (event.detail.key === owner) reconcileCites(event.detail.value);
  });
  citeHover.addEventListener('pointerover', () => clearTimeout(citeHoverTimer));
  citeHover.addEventListener('pointerout', (event) => {
    if (!citeHover.contains(event.relatedTarget) && !citeHoverAnchor?.contains(event.relatedTarget))
      scheduleCiteClose();
  });
  citeHover.addEventListener('focusout', scheduleCiteClose);
  citeHover.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeCiteHover();
    }
  });
  function citeButton(target, node, artifact, content) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tool-button';
    button.textContent = '批注';
    button.onclick = (event) => {
      event.stopPropagation();
      const locator = {
        graph: displayedGraph()?.title,
        nodeId: node?.id,
        label: artifact?.label || node?.title || displayedGraph()?.title,
        path: artifact?.path,
        kind: artifact?.kind
      };
      const media = content?.querySelector('video,audio');
      if (media) locator.seconds = media.currentTime;
      const selection = window.getSelection();
      const pre = content?.querySelector('pre');
      if (
        pre &&
        selection?.rangeCount &&
        pre.contains(selection.anchorNode) &&
        pre.contains(selection.focusNode) &&
        !selection.isCollapsed
      ) {
        locator.quote = selection.toString();
        const range = selection.getRangeAt(0).cloneRange();
        range.selectNodeContents(pre);
        range.setEnd(selection.getRangeAt(0).startContainer, selection.getRangeAt(0).startOffset);
        locator.line = range.toString().split('\n').length;
      }
      editCite(target, locator);
    };
    return button;
  }
  function finishEditing() {
    panel.querySelectorAll('.flow-cite-editor').forEach((editor) => editor.remove());
    renderNotes();
  }
  function editCite(target, locator, existing = null) {
    finishEditing();
    const form = document.createElement('div');
    form.className = 'flow-cite-editor';
    const hint = document.createElement('small');
    hint.textContent = [locator.label, citeLocation(locator)].filter(Boolean).join(' · ');
    const input = document.createElement('textarea');
    input.maxLength = 2000;
    input.placeholder = '告诉 AI 这里怎么改';
    input.setAttribute('aria-label', '批注修改要求');
    if (existing?.id) form.dataset.citeId = existing.id;
    let draft = existing;
    input.value = existing?.instruction || '';
    input.rows = 2;
    input.addEventListener('keydown', (event) => event.stopPropagation());
    input.addEventListener('blur', finishEditing);
    input.oninput = () => {
      input.style.height = 'auto';
      input.style.height = `${input.scrollHeight}px`;

      if (draft) draft = record.cites?.find((item) => item.id === draft.id) || null;
      if (!input.value.trim()) {
        if (draft) record.cites = record.cites.filter((item) => item !== draft);
        draft = null;
      } else if (draft) draft.instruction = input.value;
      else {
        if ((record.cites || []).length >= 100) return;
        draft = { ...locator, id: crypto.randomUUID(), instruction: input.value };
        (record.cites ||= []).push(draft);
      }
      form.dataset.citeId = draft?.id || '';
      save();
      attach();
      requestAnimationFrame(lines);
    };
    if (liveState?.graph && !showingExample) {
      const send = document.createElement('button');
      send.type = 'button';
      send.className = 'tool-button';
      send.textContent = '发送调整';
      send.onpointerdown = (event) => event.preventDefault();
      send.onclick = async () => {
        const item = selected(),
          key = owner,
          instruction = input.value.trim();
        if (!instruction || !item?.sessionId) return;
        send.disabled = true;
        try {
          await live.annotate(item, { ...locator, instruction });
          if (owner !== key) return;
          if (draft) record.cites = record.cites.filter((c) => c.id !== draft.id);
          save();
          attach();
          finishEditing();
          await live.load();
        } catch (error) {
          if (owner === key) {
            hint.textContent = error.message;
            send.disabled = false;
          }
        }
      };
      form.append(send);
    }
    form.append(hint, input);
    target.append(form);
    renderNotes();
    input.focus();
    input.style.height = `${input.scrollHeight}px`;
    requestAnimationFrame(lines);
  }
  document.addEventListener('pointerdown', (event) => {
    const editor = panel.querySelector('.flow-cite-editor');
    if (editor && !editor.contains(event.target)) finishEditing();
  });
  document.addEventListener('click', (event) => {
    const history = event.target.closest('[data-flow-json]');
    if (history) {
      try {
        record.dismissed = false;
        accept(normalizeFlow(JSON.parse(history.dataset.flowJson)));
      } catch (error) {
        note.textContent = error.message;
      }
    }
    const chip = event.target.closest('.prompt-file');
    if (chip?.dataset.token?.startsWith('⟦框图修改:')) {
      try {
        readCites(chip.dataset.token.slice(6, -1));
        record.open = true;
        save();
        render();
      } catch {}
    }
  });
  panel.querySelector('[data-instruction]').onclick = () => {
    prompt.value += `${prompt.value ? '\n' : ''}${flowInstruction}`;
    prompt.dispatchEvent(new Event('input', { bubbles: true }));
    prompt.focus();
    note.textContent = '指令已放入输入框，可编辑后发送。';
  };
  new ResizeObserver(() => requestAnimationFrame(lines)).observe(canvas);
  return {
    sync(key, messages) {
      if (owner !== key) {
        showingExample = false;
        owner = key;
        signature = '';
        liveState = null;
        liveOwner = '';
        manualView = false;
        viewMode = 'plan';
        panel.querySelector('[data-auto]').checked = false;
        queueMicrotask(live.load);
        record = records.get(key);
        if (!record) {
          try {
            record = JSON.parse(sessionStorage.getItem(storageKey(key)));
            if (record?.graph) record.graph = normalizeFlow(record.graph);
          } catch {
            record = null;
          }
          record ||= { graph: null, open: false, dismissed: false, source: '' };
          records.set(key, record);
        }
        render();
      }
      const graph = latestFlow(messages);
      if (!liveState?.graph && graph && JSON.stringify(graph) !== record.source) {
        record.source = JSON.stringify(graph);
        accept(graph, true);
      }
    }
  };
}
