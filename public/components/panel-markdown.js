import { normalizeStorybook } from '../../shared/contracts/storybook.js';
import { normalizeFlow } from '../modules/flow-data.js';

export const panelMarkdown = ({ flow, storybook }) => ({
  source(text) {
    if (!flow) return text;
    try {
      normalizeFlow(JSON.parse(text));
      return '```fox-flow\n' + text + '\n```';
    } catch {
      return text;
    }
  },
  code(token, code, escape) {
    try {
      if (storybook && token.lang === 'fox-storybook') {
        const graph = normalizeStorybook(JSON.parse(token.text));
        return `<button type="button" class="tool-button flow-history" data-storybook-json="${escape(JSON.stringify(graph))}">在故事书中查看 · ${escape(graph.title)}</button>`;
      }
      if (flow && token.lang === 'fox-flow') {
        const graph = normalizeFlow(JSON.parse(token.text));
        return `<button type="button" class="tool-button flow-history" data-flow-json="${escape(JSON.stringify(graph))}">在框图中查看 · ${escape(graph.title)}</button>`;
      }
    } catch {}

    if ((flow || storybook) && token.lang === 'json') {
      const button = (kind, icon, label) => `<button type="button" class="tool-button json-view-button" data-${kind}-json="${escape(token.text)}" title="${label}" aria-label="${label}"><svg class="lucide" aria-hidden="true"><use href="/icons.svg#${icon}"></use></svg></button>`;
      return `<div class="json-view-actions">${storybook ? button('storybook', 'book-open', '显示到故事书') : ''}${flow ? button('flow', 'network', '显示到框图') : ''}</div>${code}`;
    }

  },
  attributes: ['data-flow-json', 'data-storybook-json'],
});
