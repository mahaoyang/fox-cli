import { normalizeStorybook } from '../../shared/contracts/storybook.js';
import { api } from './api.js';
export { normalizeStorybook };
export function latestStorybook(messages) {
  for (const message of [...messages].reverse()) {
    if (message.role !== 'assistant') continue;
    for (const match of [
      ...String(message.text || '').matchAll(/```fox-storybook\s*\n([\s\S]*?)\n```/g)
    ].reverse()) {
      try {
        return normalizeStorybook(JSON.parse(match[1]));
      } catch {}
    }
  }
  return null;
}
const element = (tag, cls, text) => {
  const el = document.createElement(tag);
  el.className = cls;
  if (text) el.textContent = text;
  return el;
};
export function renderStorybook(
  canvas,
  graph,
  { selected, citeButton, expanded, saveExpanded, lines }
) {
  canvas.append(document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
  const open = new Set(expanded);
  const card = (item, number) => {
    const node = graph.nodes.find((n) => n.id === item.id);
    const el = element('article', 'flow-card story-card');
    el.dataset.id = item.id;
    const imageHost = element('div', 'story-image');
    const detail = element('div', 'flow-detail');
    el.append(
      imageHost,
      element('strong', 'story-title', `${number} · ${item.title}`),
      element('p', 'story-description', item.description),
      detail
    );
    if (item.image) {
      const artifact = node.artifacts[0];
      const entry = element('div', 'flow-artifact');
      entry.dataset.path = artifact.path;
      detail.append(entry);
      entry.append(citeButton(entry, node, artifact, imageHost));
      imageHost.textContent = '图片加载中…';
      const context = selected();
      if (context?.sessionId) {
        const url = `/api/instances/${encodeURIComponent(context.id)}/files?sessionId=${encodeURIComponent(context.sessionId)}&preview=${encodeURIComponent('⟦路径:' + encodeURIComponent(item.image) + '⟧')}`;
        api(url)
          .then((data) => {
            if (!imageHost.isConnected) return;
            if (data.kind !== 'image') throw new Error('文件不是可预览的图片');
            const image = element('img', '');
            image.alt = item.description || item.title;
            image.src = `data:${data.mime};base64,${data.data}`;
            image.onerror = () => {
              imageHost.textContent = '图片无法解码';
            };
            const zoom = element('button', 'story-zoom');
            zoom.type = 'button';
            zoom.setAttribute('aria-label', `查看大图：${item.title}`);
            zoom.append(image);
            zoom.onclick = () => {
              const dialog = element('dialog', 'story-lightbox');
              const close = element('button', 'tool-button', '关闭');
              close.type = 'button';
              const full = image.cloneNode();
              dialog.append(close, full);
              document.body.append(dialog);
              close.onclick = () => dialog.close();
              dialog.addEventListener('close', () => dialog.remove());
              dialog.showModal();
              close.focus();
            };
            imageHost.replaceChildren(zoom);
          })
          .catch((error) => {
            if (imageHost.isConnected) imageHost.textContent = `图片加载失败：${error.message}`;
          });
      } else imageHost.textContent = '请选择会话查看图片';
    } else {
      imageHost.textContent =
        { pending: '文本预览', running: '图片生成中…', error: '图片生成失败' }[item.status] ||
        '文本预览';
      if (item.status === 'error') {
        const retry = element('button', 'tool-button', '重新分析');
        retry.type = 'button';
        retry.onclick = () => {
          const prompt = document.querySelector('#prompt-input');
          prompt.value += `\n请重试故事板 ${graph.title} 中 ${item.id}（${item.title}）的已有图片与说明，不生成图片，完成后输出完整 fox-storybook 代码围栏（起始行必须为 \`\`\`fox-storybook，结束行必须为 \`\`\`，不得使用普通 json 围栏）。`;
          prompt.dispatchEvent(new Event('input', { bubbles: true }));
          prompt.focus();
        };
        detail.append(retry);
      }
    }
    detail.append(citeButton(detail, node));
    return el;
  };
  graph.shots.forEach((shot, index) => {
    const row = element('section', 'story-row');
    const branch = element('div', 'story-branch');
    const main = element('div', 'story-main');
    main.append(card(shot, String(index + 1).padStart(2, '0')));
    if (shot.frames.length) {
      const toggle = element('button', 'tool-button story-expand');
      toggle.type = 'button';
      const update = () => {
        branch.hidden = !open.has(shot.id);
        toggle.textContent = `${branch.hidden ? '展开' : '收起'}关键帧 · ${shot.frames.length}`;
        toggle.setAttribute('aria-expanded', String(!branch.hidden));
        requestAnimationFrame(lines);
      };
      toggle.onclick = () => {
        const scroll = canvas.closest('.flow-scroll');
        const before = main.getBoundingClientRect();
        open.has(shot.id) ? open.delete(shot.id) : open.add(shot.id);
        saveExpanded([...open]);
        update();
        const after = main.getBoundingClientRect();
        scroll.scrollLeft += after.left - before.left;
        scroll.scrollTop += after.top - before.top;
      };
      main.append(toggle);
      shot.frames.forEach((frame, n) => branch.append(card(frame, `${index + 1}.${n + 1}`)));
      update();
    }
    row.append(branch, main);
    canvas.append(row);
  });
}
export function storybookLines(canvas, graph) {
  const svg = canvas.querySelector(':scope > svg');
  if (!svg || !graph) return;
  svg.replaceChildren();
  svg.setAttribute('width', canvas.scrollWidth);
  svg.setAttribute('height', canvas.scrollHeight);
  const box = canvas.getBoundingClientRect();
  const find = (id) =>
    [...canvas.querySelectorAll('.flow-card')].find((el) => el.dataset.id === id);
  const draw = (d) => {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.append(path);
  };
  graph.shots.forEach((shot, i) => {
    const a = find(shot.id)?.getBoundingClientRect();
    if (!a) return;
    if (i + 1 < graph.shots.length) {
      const b = find(graph.shots[i + 1].id).getBoundingClientRect();
      const x = a.x + a.width / 2 - box.x;
      draw(`M${x} ${a.bottom - box.y}V${b.top - box.y}m-3 -4 3 4 3 -4`);
    }
    for (const frame of shot.frames) {
      const el = find(frame.id);
      if (el.closest('.story-branch').hidden) continue;
      const b = el.getBoundingClientRect();
      const x1 = a.left - box.x,
        x2 = b.right - box.x,
        y1 = a.top + 45 - box.y,
        y2 = b.top + 45 - box.y,
        mid = (x1 + x2) / 2;
      const radius = Math.min(10, Math.abs(x1 - x2) / 4, Math.abs(y2 - y1) / 2);
      const direction = Math.sign(y2 - y1);
      draw(
        `M${x1} ${y1}H${mid + radius}` +
          `Q${mid} ${y1} ${mid} ${y1 + direction * radius}` +
          `V${y2 - direction * radius}` +
          `Q${mid} ${y2} ${mid - radius} ${y2}` +
          `H${x2}m4 -3 -4 3 4 3`
      );
    }
  });
}
