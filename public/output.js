import { normalizeStorybook } from '../shared/contracts/storybook.js';
import { normalizeFlow } from './modules/flow-data.js';
import { localPath, webUrl } from '../shared/policies/local-paths.js';
export function renderMarkdown(text) {
  const escape = value => String(value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const renderer = new globalThis.marked.Renderer();
  const reference = (file, label) => `<button type="button" class="local-path" data-local-path="${escape(file)}" title="在文件管理器中打开：${escape(file)}">${label}</button>`;
  const externalLink = (url, label) => `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer" title="在浏览器中打开：${escape(url)}">${label}</a>`;
  renderer.link = function(token) {
    const url = webUrl(token.href);
    if (url) return externalLink(url, this.parser.parseInline(token.tokens));
    const file = localPath(token.href);
    return file ? reference(file, this.parser.parseInline(token.tokens)) : globalThis.marked.Renderer.prototype.link.call(this, token);
  };
  renderer.codespan = function(token) {
    const url = webUrl(token.text);
    if (url) return externalLink(url, `<code>${escape(token.text)}</code>`);
    const file = localPath(token.text, { inline: true });
    return file ? reference(file, `<code>${escape(token.text)}</code>`) : globalThis.marked.Renderer.prototype.codespan.call(this, token);
  };
  renderer.code = function(token) {
    try {
      if (token.lang === 'fox-storybook') {
        const graph = normalizeStorybook(JSON.parse(token.text));
        return `<button type="button" class="tool-button flow-history" data-storybook-json="${escape(JSON.stringify(graph))}">在故事书中查看 · ${escape(graph.title)}</button>`;
      }
      if (token.lang === 'fox-flow') {
        const graph = normalizeFlow(JSON.parse(token.text));
        return `<button type="button" class="tool-button flow-history" data-flow-json="${escape(JSON.stringify(graph))}">在框图中查看 · ${escape(graph.title)}</button>`;
      }
    } catch {}
    const code = globalThis.marked.Renderer.prototype.code.call(this, token);
    if (token.lang === 'json') {
      const button = (kind, icon, label) => `<button type="button" class="tool-button json-view-button" data-${kind}-json="${escape(token.text)}" title="${label}" aria-label="${label}"><svg class="lucide" aria-hidden="true"><use href="/icons.svg#${icon}"></use></svg></button>`;
      return `<div class="json-view-actions">${button('storybook', 'book-open', '显示到故事书')}${button('flow', 'network', '显示到框图')}</div>${code}`;
    }
    return code;
  };
  let source = String(text || '');
  try { normalizeFlow(JSON.parse(source)); source = '```fox-flow\n' + source + '\n```'; } catch {}
  const html = globalThis.marked.parse(source, { gfm: true, breaks: true, renderer });
  return globalThis.DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ['p','br','strong','em','del','code','pre','blockquote','ul','ol','li','h1','h2','h3','h4','h5','h6','hr','table','thead','tbody','tr','th','td','a','input','button','div','svg','use'],
    ALLOWED_ATTR: ['href','target','rel','title','class','start','type','checked','disabled','align','data-local-path','data-flow-json','data-storybook-json','aria-label','aria-hidden'],
    FORBID_TAGS: ['img','style','script'],
  });
}

// Keep long sections readable while streaming; expanded state is restored by key.
export function foldOutput(container, outputIndex, openDetails = new Set()) {
  const makeFold = (nodes, label, key) => {
    const details = document.createElement('details');
    details.className = 'output-fold'; details.dataset.detail = key;
    details.open = openDetails.has(key);
    const summary = document.createElement('summary');
    const title = document.createElement('span'); title.className = 'output-fold-title';
    const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    arrow.classList.add('lucide', 'output-fold-arrow'); arrow.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '/icons.svg#chevron-right'); arrow.append(use);
    title.append(arrow, document.createTextNode(label));
    const preview = document.createElement('span'); preview.className = 'output-preview';
    preview.textContent = nodes.map(node => node.textContent).join('\n').trim();
    const hint = document.createElement('span'); hint.className = 'output-expand-hint'; hint.textContent = '展开';
    summary.append(title, preview, hint);
    nodes[0].before(details);
    const body = document.createElement('div'); body.className = 'output-fold-body';
    body.append(...nodes); details.append(summary, body);
  };
  // Fold the content below each heading, retaining the heading as a compact title.
  let section = 0;
  for (const heading of [...container.querySelectorAll(':scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6')]) {
    const nodes = [];
    let next = heading.nextElementSibling;
    while (next && !/^H[1-6]$/.test(next.tagName)) { nodes.push(next); next = next.nextElementSibling; }
    const length = nodes.reduce((sum, node) => sum + node.textContent.length, 0);
    const lines = nodes.reduce((sum, node) => sum + node.textContent.split('\n').length, 0);
    const key = `section-${outputIndex}-${section++}`;
    if (nodes.length && (length > 420 || lines > 10)) {
      makeFold(nodes, heading.textContent, key);
      heading.remove();
    }
  }
  let codeIndex = 0;
  for (const pre of [...container.querySelectorAll('pre')]) {
    if (pre.closest('.output-fold')) continue;
    const key = `code-${outputIndex}-${codeIndex++}`;
    if (pre.textContent.split('\n').length > 6) makeFold([pre], '代码', key);
  }
}
