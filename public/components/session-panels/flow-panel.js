import { loadComponentStyle } from '../../core/component-slots.js';
import { initPromptEditor } from '../../features/composer/prompt-editor.js';
import { bindUserInputFiles } from '../../features/composer/user-input.js';
import { createStorybookViewport } from './storybook-viewport.js';
import { storybookExample, storybookInstructionRequest } from './storybook-content.js';
import { normalizeStorybook, latestStorybook, renderStorybook, storybookLines } from './storybook.js';
import { createAnnotationCards } from '../../features/composer/annotation-cards.js';
import { annotationGraphId, createAnnotationDrafts } from '../../features/composer/annotation-drafts.js';
import { flowInstructionToken } from '../../../shared/contracts/flow-instruction.js';
import { readCites, citeLocation } from '../../../shared/contracts/flow-cites.js';
import { flowExample, flowInstructionRequest } from './flow-panel-content.js';
import { api } from '../../core/api.js';
import { createFlowLiveClient } from './flow-live.js';
import { renderMarkdown } from '../../ui/markdown.js';
import { latestFlow, normalizeFlow } from './flow-data.js';
import { positionHoverCard } from '../../ui/hover-cards.js';

export function createFlowPanel({ selected = () => null, annotations, realtime = true, storybook = false, liveOnly = false } = {}) {
  const slot = document.querySelector('template[data-component-slot="workspace-panels"]');
  if (!slot) throw new Error('缺少会话面板插槽');
  loadComponentStyle(new URL('./flow.css', import.meta.url));
  if (storybook) loadComponentStyle(new URL('./storybook.css', import.meta.url));
  if (!annotations) {
    const drafts = new Map(); // Standalone views; the app injects durable session resources.
    annotations = createAnnotationDrafts({ get: key => drafts.get(key) || {}, set: (key, patch) => drafts.set(key, { ...drafts.get(key), ...patch }) });
  }
  const normalize = storybook ? normalizeStorybook : normalizeFlow;
  const label = liveOnly ? 'Fox Live' : storybook ? '故事板' : '框图';
  const body = document.querySelector('.chat-body'),
    toggle = document.querySelector(liveOnly ? '#fox-live-toggle' : storybook ? '#storybook-toggle' : '#flow-toggle');
  const panel = document.createElement('aside');
  panel.dataset.componentView = 'session-panels';
  panel.className = 'flow-panel hidden' + (storybook ? ' storybook-panel' : '');
  panel.setAttribute('aria-label', liveOnly ? 'Fox Live' : '会话框图');
  panel.innerHTML =
    '<header><b>框图</b><div class="flow-toolbar"><label class="flow-realtime"><input type="checkbox" role="switch" data-realtime>实时</label><button type="button" class="tool-button" data-example aria-pressed="false">示例</button><button type="button" class="tool-button" data-instruction="plan">注入规划</button><button type="button" class="tool-button" data-instruction="analysis">注入分析</button><button type="button" class="tool-button flow-clear" data-clear title="清空当前框图" aria-label="清空当前框图"><svg class="lucide" aria-hidden="true"><use href="/icons.svg#brush-cleaning"></use></svg></button></div></header><p class="flow-note" role="status"></p><div class="flow-scroll"><div class="flow-canvas"></div></div>';
  if (liveOnly) panel.querySelector('[data-example]').classList.add('hidden');
  if (storybook) {
    panel.setAttribute('aria-label', '故事板');
    createStorybookViewport(panel, lines);
    const fullscreen = document.createElement('button');
    fullscreen.type = 'button';
    fullscreen.className = 'tool-button flow-clear';
    fullscreen.dataset.fullscreen = '';
    fullscreen.innerHTML = '<svg class="lucide" aria-hidden="true"><use href="/icons.svg#maximize"></use></svg>';
    const syncFullscreen = () => {
      const active = document.fullscreenElement === panel;
      fullscreen.title = active ? '退出全屏' : '全屏';
      fullscreen.setAttribute('aria-label', fullscreen.title);
      fullscreen.setAttribute('aria-pressed', String(active));
      requestAnimationFrame(lines);
    };
    fullscreen.onclick = async () => {
      try {
        if (document.fullscreenElement === panel) await document.exitFullscreen();
        else await panel.requestFullscreen();
      } catch (error) {
        note.textContent = `全屏切换失败：${error.message}`;
      }
    };
    panel.querySelector('.flow-toolbar').append(fullscreen);
    document.addEventListener('fullscreenchange', syncFullscreen);
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && document.fullscreenElement === panel && !panel.querySelector('dialog[open]')) {
        document.exitFullscreen().catch(() => {});
      }
    });
    syncFullscreen();
  }
  slot.before(panel);
  const canvas = panel.querySelector('.flow-canvas'),
    note = panel.querySelector('.flow-note');
  const prompt = document.querySelector('#prompt-input');
  let owner = '', viewRevision = 0,
    record = { graph: null, open: false, dismissed: false, source: '' },
    signature = '',
    renderedGraph = null;
  const citeHover = document.createElement('section');
  citeHover.dataset.componentView = 'session-panels';
  citeHover.className = 'hover-card flow-cite-hover hidden';
  citeHover.setAttribute('role', 'dialog');
  citeHover.setAttribute('aria-label', '编辑框图修改');
  document.body.append(citeHover);
  let showingExample = false;
  let liveState = null,
    liveOwner = '';
  panel.querySelector('.flow-realtime').classList.toggle('hidden', !realtime || liveOnly);
  const live = realtime ? createFlowLiveClient({
    selected: () => ({ ...selected(), key: owner, viewRevision }),
    receive: receiveLive,
    kind: storybook ? 'storybook' : 'flow',
    reportError(error, key) {
      if (owner === key) note.textContent = `实时${label}读取失败：${error.message}`;
    }
  }) : null;
  function receiveLive(data, key = owner) {
    if (owner !== key || (liveOwner === key && liveState && data.revision < liveState.revision)) return;
    liveOwner = key;
    liveState = data;
    const incoming = storybook ? data.storybook : data.graph;
    if (incoming && record.graphMode !== 'offline') {
      const graph = normalize(incoming);
      if (JSON.stringify(graph) !== record.clearedGraph) accept(graph, true);
    }
  }
  const displayedGraph = () => (showingExample ? (storybook ? storybookExample : flowExample) : record.graph);
  const records = new Map();
  const storageKey = (key) => `${liveOnly ? 'fox-live' : storybook ? 'fox-storybook' : 'fox-flow'}:${key}`;
  let citeHoverAnchor = null,
    citeHoverTimer;
  function save() {
    if (owner) {
      try {
        sessionStorage.setItem(storageKey(owner), JSON.stringify(record));
      } catch {}
    }
  }
  function visibility() {
    const open = !!record?.open;
    if (!open) {
      panel.querySelectorAll('video,audio').forEach((media) => media.pause());
      if (document.fullscreenElement === panel) document.exitFullscreen().catch(() => {});
    }
    panel.classList.toggle('hidden', !open);
    body.classList.toggle('flow-open', !!body.querySelector('.flow-panel:not(.hidden)'));
    if (open) body.dispatchEvent(new CustomEvent('story-view-open', { detail: panel }));
    toggle.setAttribute('aria-expanded', String(open));
    if (open) body.dispatchEvent(new Event('workspace-open'));
  }
  body.addEventListener('story-view-open', event => {
    if (event.detail !== panel && record.open) { record.open = false; save(); visibility(); }
  });
  function lines() {
    if (storybook) return storybookLines(canvas, renderedGraph);
    const svg = canvas.querySelector('svg');
    if (!svg) return;
    svg.replaceChildren();
    const rows = [...canvas.querySelectorAll('.flow-row')];
    svg.setAttribute('width', Math.max(canvas.clientWidth, ...rows.map((row) => row.scrollWidth)));
    svg.setAttribute('height', canvas.clientHeight);
    const box = canvas.getBoundingClientRect();
    const ns = 'http://www.w3.org/2000/svg';
    for (const edge of renderedGraph.edges) {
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
    panel.querySelector('[data-realtime]').checked = !!record.realtime;
    const exampleButton = panel.querySelector('[data-example]');
    exampleButton.textContent = showingExample ? '当前' : '示例';
    exampleButton.setAttribute('aria-pressed', String(showingExample));
    panel.querySelector('header b').textContent = displayedGraph()?.title || label;
    const next = JSON.stringify([displayedGraph(), liveState?.events]);
    if (next === signature) {
      requestAnimationFrame(lines);
      return;
    }
    // Keep the native textarea attached while editing (including IME and undo).
    // Apply graph replacements as soon as the inline edit is finished.
    if (editorHost.querySelector('.flow-cite-editor')) { renderAnnotationCards(); return; }
    signature = next;
    renderedGraph = displayedGraph();
    const scroll = panel.querySelector('.flow-scroll'),
      position = scroll.scrollTop;
    const expanded = new Set([...canvas.querySelectorAll('details[open]')].map((el) => el.dataset.id));
    canvas.replaceChildren();
    canvas.style.minWidth = '';
    if (!displayedGraph()) {
      note.textContent = storybook ? '注入规划生成文本故事书预览；注入分析整理当前会话已有图片与分镜说明。' : '新任务前注入规划；回答完成后注入分析，再现流程与交付物。';
      return;
    }
    panel.querySelector('header b').textContent = displayedGraph().title;
    note.textContent = '';
    if (storybook) {
      renderStorybook(canvas, renderedGraph, { selected, citeButton, expanded: record.expanded || [], saveExpanded(ids) { record.expanded = ids; save(); }, lines });
      if (showingExample) canvas.querySelectorAll('.flow-detail button').forEach(button => { button.disabled = true; });
      renderNotes(); renderAnnotationCards(); scroll.scrollTop = position; requestAnimationFrame(lines); return;
    }
    const levelCounts = displayedGraph().levels.reduce((counts, level) => {
      counts[level] = (counts[level] || 0) + 1;
      return counts;
    }, {});
    canvas.append(document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
    for (let rank = 0; rank <= Math.max(...displayedGraph().levels); rank++) {
      const row = document.createElement('div');
      row.className = 'flow-row';
      row.style.gridTemplateColumns = `repeat(${levelCounts[rank] || 1}, minmax(0, 1fr))`;
      displayedGraph().nodes.forEach((node, index) => {
        if (displayedGraph().levels[index] !== rank) return;
        const card = document.createElement('details');
        card.className = 'flow-card';
        card.dataset.id = node.id;
        const currentStatus = node.observation?.status || node.status;
        card.dataset.status = currentStatus;
        card.open = expanded.has(node.id);
        const heading = document.createElement('summary'),
          title = document.createElement('strong'),
          status = document.createElement('small');
        title.textContent = node.title;
        const statusLabels = {
          pending: '待开始',
          running: '进行中',
          done: '完成',
          error: '异常',
          waiting: '等待',
          skipped: '跳过',
          cancelled: '取消'
        };
        status.textContent = statusLabels[currentStatus] || currentStatus;
        if (node.observation?.progress != null)
          status.textContent += ` · ${node.observation.progress}%`;
        if (node.observation?.stale) status.textContent += ' · 可能过期';
        heading.append(title, status);
        card.append(heading);
        const summary = document.createElement('p');
        summary.className = 'flow-summary';
        summary.textContent = node.summary;
        if (node.summary) heading.append(summary);
        const detail = document.createElement('div');
        detail.className = 'flow-detail';
        if (node.detail && node.detail !== node.summary)
          detail.innerHTML = renderMarkdown(node.detail);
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
          open.dataset.localPath = artifact.path; open.dataset.open = 'directory';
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
        if (node.plan?.goal) fact(`目标：${node.plan.goal}`);
        if (node.plan?.acceptance) fact(`完成标准：${node.plan.acceptance}`);
        if (node.observation) {
          const o = node.observation;
          fact(
            `实际观测：${statusLabels[o.status] || o.status}${o.progress === null ? '' : ` · ${o.progress}%`} · ${o.message}${o.stale ? ' · 状态可能过期' : ''}`
          );
          if (o.observedAt) fact(`更新时间：${new Date(o.observedAt).toLocaleString()}`);
          if (o.progress !== null) {
            const progress = document.createElement('progress');
            progress.max = 100;
            progress.value = o.progress;
            facts.append(progress);
          }
        }
        for (const e of liveState?.events || [])
          if (e.payload?.nodeId === node.id)
            fact(
              `调整 #${e.seq} · ${{ pending: '已保存，待投递', delivered: '已投递，待处理', processed: 'AI 已确认处理', unconfirmed: '投递结果待确认' }[e.delivery] || e.delivery}：${e.payload.instruction}`
            );
        if (facts.childNodes.length) detail.prepend(facts);
        const actions = document.createElement('div');
        actions.className = 'flow-actions';
        actions.append(citeButton(detail, node));
        detail.append(actions);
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
    renderAnnotationCards();
    scroll.scrollTop = position;
    requestAnimationFrame(lines);
  }
  function accept(graph, automatic = false) {
    showingExample = false;
    record.graph = graph;
    if (!automatic) record.open = true;
    save();
    render();
  }
  toggle.addEventListener('click', () => {
    showingExample = false;
    record.open = !record.open;
    record.dismissed = !record.open;
    if (!record.open) finishEditing();
    save();
    render();
  });
  panel.querySelector('[data-clear]').onclick = () => {
    record.clearedGraph = JSON.stringify(record.graph);
    record.graph = null;
    showingExample = false;
    closeCiteHover();
    save();
    render();
  };
  panel.querySelector('[data-example]').onclick = () => {
    showingExample = !showingExample;
    render();
  };
  panel.querySelector('[data-realtime]').onchange = (event) => {
    record.realtime = event.target.checked;
    save();
  };
  let identityGraph, identity;
  function graphIdentity() {
    if (identityGraph !== record.graph) { identityGraph = record.graph; identity = annotationGraphId(record.graph); }
    return identity;
  }
  function citeTarget(item) {
    if (showingExample || (item.graphId ? item.graphId !== graphIdentity() : item.graph !== record.graph?.title)) return null;
    const card = [...canvas.querySelectorAll('.flow-card')].find((el) => el.dataset.id === item.nodeId);
    if (!card) return null;
    const target = item.path && !storybook
      ? [...card.querySelectorAll('.flow-artifact')].find((el) => el.dataset.path === item.path)
      : card.querySelector('.flow-detail');
    return target ? { card, target } : null;
  }
  function renderNotes() {
    panel.querySelectorAll('.flow-saved-notes').forEach((el) => el.remove());
    if (showingExample) return;
    for (const item of annotations.get(owner)) {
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
  document.addEventListener('annotation-locate', event => { if ((event.detail.protocol === 'fox-storybook') === storybook) locateCite(event.detail); });
  const editorHost = panel;
  let pendingSignature = '';
  function removeAnnotation(id) {
    annotations.set(owner, annotations.get(owner).filter(item => item.id !== id));
  }
  function renderAnnotationCards(change) {
    const next = JSON.stringify([owner, annotations.get(owner), graphIdentity(), showingExample]);
    if (next === pendingSignature) return;
    pendingSignature = next;
    const cards = createAnnotationCards(annotations.get(owner), {
      edit: item => { if ((item.protocol === 'fox-storybook') === storybook) locateCite(item); else document.dispatchEvent(new CustomEvent('annotation-locate', { detail: item })); },
      remove: removeAnnotation
    });
    const scope = owner;
    prompt.setAnnotationCards?.(cards, {
      scope,
      consumed: change === 'consumed',
      ids: annotations.get(owner).map(item => item.id),
      retain: ids => annotations.retain(scope, ids),
      restore: ids => annotations.restore(scope, ids)
    });
  }

  function attach(change) {
    for (const editor of editorHost.querySelectorAll('.flow-cite-editor[data-cite-id]'))
      if (editor.dataset.citeId && !annotations.get(owner).some(item => item.id === editor.dataset.citeId)) { editor.dataset.finished = 'true'; editor.remove(); }
    renderNotes();
    // Do not detach a focused editor: native undo and IME belong to that textarea.
    renderAnnotationCards(change);
  }
  annotations.subscribe((key, change) => { if (key === owner) attach(change); });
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
      editCite(note, item, item);
      return;
    }
    const { card, target } = location;
    card.open = true;
    if (storybook) {
      const branch = card.closest('.story-branch');
      if (branch?.hidden) branch.parentElement.querySelector('.story-expand')?.click();
    }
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
    if ((data.items[0]?.protocol === 'fox-storybook') !== storybook) return;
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
      const item = (annotations.get(owner)).find((item) => item.id === data.items[0].id) || data.items[0];
      closeCiteHover();
      locateCite(item);
    };
    citeHover.append(text);
    if (anchor.closest('#prompt-input')) citeHover.append(edit);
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
    button.onpointerdown = event => event.preventDefault();
    button.onclick = (event) => {
      event.stopPropagation();
      const locator = {
        protocol: storybook ? 'fox-storybook' : 'fox-flow',
        shotId: node?.shotId,
        frameId: node?.frameId,
        graphId: graphIdentity(),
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
      if ([...target.children].some(child => child.classList.contains('flow-cite-editor'))) {
        finishEditing();
        return;
      }
      const existing = annotations.get(owner).find(item =>
        ['graphId', 'nodeId', 'path', 'kind', 'seconds', 'quote', 'line'].every(key => item[key] === locator[key]));
      editCite(target, locator, existing || null);
    };
    return button;
  }
  function finishEditing() {
    editorHost.querySelectorAll('.flow-cite-editor').forEach((editor) => { editor.dataset.finished = 'true'; editor.remove(); });
    if (owner && annotations.get(owner).some(item => !item.instruction.trim()))
      annotations.set(owner, annotations.get(owner).filter(item => item.instruction.trim()));
    renderNotes();
    renderAnnotationCards();
    render();
  }
  function editCite(target, locator, existing = null) {
    finishEditing();
    // Finishing a previous edit may have applied a deferred graph refresh.
    target = citeTarget(locator)?.target || target;
    if (!target.isConnected) return;
    target.closest('.flow-card')?.setAttribute('open', '');
    record.open = true;
    visibility();
    const form = document.createElement('div');
    form.className = 'flow-cite-editor';
    const hint = document.createElement('small');
    hint.hidden = true;
    const source = document.createElement('textarea');
    form.append(source);
    const input = initPromptEditor(source);
    input.dataset.placeholder = '告诉 AI 这里怎么改';
    input.setAttribute('aria-label', '批注修改要求');
    if (existing?.id) form.dataset.citeId = existing.id;
    let draft = existing;
    input.value = existing?.instruction || '';
    input.addEventListener('keydown', (event) => event.stopPropagation());
    const editingOwner = owner;
    input.addEventListener('blur', () => { updateCite(); });
    let composing = false;
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', () => { composing = false; updateCite(); });
    input.addEventListener('input', (event) => {
      if (!composing && !event.isComposing) updateCite();
    });
    function updateCite() {
      if (owner !== editingOwner || composing || form.dataset.finished === 'true') return;
      input.style.height = 'auto';
      input.style.height = `${input.scrollHeight}px`;

      if (draft) draft = annotations.get(owner).find((item) => item.id === draft.id) || null;
      if (draft) {
        draft = { ...draft, instruction: input.value };
        annotations.set(owner, annotations.get(owner).map(item => item.id === draft.id ? draft : item));
      }
      else if (input.value.trim()) {
        if (annotations.get(owner).length >= 100) {
          hint.textContent = '最多保存 100 条批注，请先发送或移除部分批注';
          hint.hidden = false;
          return;
        }
        draft = { ...locator, id: crypto.randomUUID(), instruction: input.value };
        annotations.set(owner, [...annotations.get(owner), draft]);
      }
      form.dataset.citeId = draft?.id || '';
      save();
      attach();
      requestAnimationFrame(lines);
    }
    form.prepend(hint);
    bindUserInputFiles({ input, wrap: form, selected, ensureSession: async () => false });
    form.addEventListener('focusout', () => {
      setTimeout(() => {
        if (!composing && !form.contains(document.activeElement)) { updateCite(); finishEditing(); }
      }, 0);
    });
    target.append(form);
    renderNotes();
    input.focus();
    input.style.height = `${input.scrollHeight}px`;
    requestAnimationFrame(lines);
  }
  document.addEventListener('click', (event) => {
    const history = !liveOnly && event.target.closest(storybook ? '[data-storybook-json]' : '[data-flow-json]');
    if (history) {
      try {
        record.dismissed = false;
        accept(normalize(JSON.parse(storybook ? history.dataset.storybookJson : history.dataset.flowJson)));
      } catch (error) {
        record.open = true;
        record.dismissed = false;
        render();
        note.textContent = `无法显示到${label}：${error.message}`;
      }
    }
    const chip = event.target.closest('.prompt-file');
    if (chip?.dataset.token?.startsWith('⟦框图修改:')) {
      try { if ((readCites(chip.dataset.token.slice(6, -1)).items[0]?.protocol === 'fox-storybook') !== storybook) return; } catch { return; }
      try {
        readCites(chip.dataset.token.slice(6, -1));
        record.open = true;
        save();
        render();
      } catch {}
    }
  });
  const instructionButtons = [...panel.querySelectorAll('[data-instruction]')];
  async function injectInstruction(event) {
    const item = selected(),
      revision = viewRevision,
      button = event.currentTarget;
    if (!item?.sessionId) return;
    const mode = storybook
      ? storybookInstructionRequest(button.dataset.instruction, realtime && (liveOnly || record.realtime))
      : flowInstructionRequest(button.dataset.instruction, realtime && (liveOnly || record.realtime));
    instructionButtons.forEach((entry) => {
      entry.disabled = true;
    });
    try {
      const instruction = mode.live ? (await live.instruction(item)).instruction : '';
      if (viewRevision !== revision) return;
      record.graphMode = mode.live ? 'live' : 'offline';
      save();
      const token = flowInstructionToken({ protocol: storybook ? 'fox-storybook' : 'fox-flow', mode: button.dataset.instruction, live: mode.live, text: `${instruction ? instruction + '\n' : ''}${mode.text}` });
      prompt.value += `${prompt.value ? '\n' : ''}${token}`;
      prompt.dispatchEvent(new Event('input', { bubbles: true }));
      prompt.focus();
      note.textContent = `${mode.label}指令已放入输入框，可编辑后发送。`;
    } catch (error) {
      if (viewRevision === revision) note.textContent = `读取指令失败：${error.message}`;
    } finally {
      if (viewRevision === revision) instructionButtons.forEach((entry) => {
        entry.disabled = false;
      });
    }
  }
  instructionButtons.forEach((button) => {
    button.onclick = injectInstruction;
  });
  new ResizeObserver(() => requestAnimationFrame(lines)).observe(canvas);
  return {
    sync(key, messages) {
      if (owner !== key) {
        finishEditing();
        showingExample = false;
        owner = key;
        viewRevision++;
        instructionButtons.forEach(button => { button.disabled = false; });
        signature = '';
        renderedGraph = null;
        liveState = null;
        liveOwner = '';
        if (live) queueMicrotask(live.load);
        record = records.get(key);
        if (!record) {
          try {
            record = JSON.parse(sessionStorage.getItem(storageKey(key)));
            if (record?.graph) record.graph = normalize(record.graph);
          } catch {
            record = null;
          }
          record ||= { graph: null, open: false, dismissed: false, source: '' };
          records.set(key, record);
        }
        annotations.migrate(key, '', record.cites || []);
        delete record.cites;
        save();
        render();
      }
      renderNotes();
      renderAnnotationCards();
      const graph = liveOnly ? null : storybook ? latestStorybook(messages) : latestFlow(messages);
      if ((record.graphMode === 'offline' || !(storybook ? liveState?.storybook : liveState?.graph)) && graph && JSON.stringify(graph) !== record.source) {
        record.source = JSON.stringify(graph);
        accept(graph, true);
      }
    }
  };
}
