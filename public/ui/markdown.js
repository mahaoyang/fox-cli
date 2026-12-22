import { absoluteLocalPath, localPath, webUrl } from '../../shared/policies/local-paths.js';
import { baseName, chipName, fileIcons, fileKind } from './file-chip.js';
let markdownExtension;
// Common prose punctuation can terminate a bare URL without a separating space.
const BARE_WEB_URL = /^(?:https?:\/\/|www\.)[^\s，。！？；：、（）「」『』《》【】〈〉〔〕“”‘’…—]+/i;
export function registerMarkdownExtension(extension) {
  markdownExtension = extension;
}

export function renderMarkdown(text) {
  const escape = value => String(value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const renderer = new globalThis.marked.Renderer();
  // Same chip as an attachment. Absolute paths shorten to the file name; relative ones stay as written, since they tell same-named files apart.
  const reference = (file, text, html = '') => {
    const absolute = absoluteLocalPath(file) && localPath(text, { inline: true }) === file, label = absolute ? baseName(text) : text;
    const kind = /[\\/]$/.test(file) ? 'folder' : fileKind(file);
    const name = html && !absolute ? `<span class="prompt-file-name">${html}</span>` : absolute ? chipName(label, escape) : `<span class="prompt-file-name"><span class="prompt-file-stem">${escape(label)}</span></span>`;
    // A line number is part of the text but not of the path that opens.
    const copied = !html && text !== file ? ` data-copy-text="${escape(text)}"` : '';
    return `<button type="button" class="local-path prompt-file${absolute ? '' : ' is-relative'}" data-kind="${kind}" data-token="${escape(`⟦路径:${encodeURIComponent(file)}⟧`)}" data-local-path="${escape(file)}"${copied}${/\p{Script=Han}/u.test(label) ? ' data-cjk="true"' : ''} title="${escape(file)}\n右键有更多功能"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${fileIcons[kind]}"></path></svg>${name}</button>`;
  };
  const externalLink = (url, label) => `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer" title="在浏览器中打开：${escape(url)}">${label}</a>`;
  renderer.link = function(token) {
    const url = webUrl(token.href);
    if (url) return externalLink(url, this.parser.parseInline(token.tokens));
    const file = localPath(token.href);
    return file ? reference(file, token.text, this.parser.parseInline(token.tokens)) : globalThis.marked.Renderer.prototype.link.call(this, token);
  };
  renderer.codespan = function(token) {
    const url = webUrl(token.text);
    if (url) return externalLink(url, `<code>${escape(token.text)}</code>`);
    const file = localPath(token.text, { inline: true });
    return file ? reference(file, token.text) : globalThis.marked.Renderer.prototype.codespan.call(this, token);
  };
  renderer.code = function(token) {
    const code = globalThis.marked.Renderer.prototype.code.call(this, token);
    return markdownExtension?.code(token, code, escape) ?? code;
  };
  const tokenizer = new globalThis.marked.Tokenizer();
  tokenizer.url = function(src) {
    const candidate = BARE_WEB_URL.exec(src)?.[0];
    return globalThis.marked.Tokenizer.prototype.url.call(this, candidate ?? src);
  };
  const textSource = String(text || '');
  const source = markdownExtension?.source(textSource) ?? textSource;
  const html = globalThis.marked.parse(source, { gfm: true, breaks: true, renderer, tokenizer });
  return globalThis.DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ['p','br','strong','em','del','code','pre','blockquote','ul','ol','li','h1','h2','h3','h4','h5','h6','hr','table','thead','tbody','tr','th','td','a','input','button','div','svg','use','path','span'],
    ALLOWED_ATTR: ['href','target','rel','title','class','start','type','checked','disabled','align','data-local-path','data-token','data-kind','data-copy-text','data-cjk','viewbox','d',...(markdownExtension?.attributes ?? []),'aria-label','aria-hidden'],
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
    const labelEl = document.createElement('span'); labelEl.className = 'output-fold-label';
    labelEl.textContent = label;
    const hint = document.createElement('span'); hint.className = 'output-expand-hint'; hint.textContent = '展开';
    title.append(arrow, labelEl, hint);
    summary.append(title);
    // Dragging across the title can also fire a click on the summary.
    summary.addEventListener("click", event => {
      const selection = document.getSelection();
      if (event.detail && selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(summary)) event.preventDefault();
    });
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
