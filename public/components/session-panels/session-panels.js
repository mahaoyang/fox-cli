import { createFlowPanel } from './flow-panel.js';
import { insertComponent } from '../../core/component-slots.js';
import { panelMarkdown } from './panel-markdown.js';

export { panelMarkdown };

export function mountPanels({ selected, annotations, realtime, flow, storybook }) {
  const views = [
    ...(storybook ? [{ id: 'storybook-toggle', label: '故事板', hint: '查看分镜和素材', icon: 'book-open', storybook: true }] : []),
    ...(flow ? [{ id: 'flow-toggle', label: '框图', hint: '查看流程和进度', icon: 'network' }] : []),
    ...(realtime && !flow ? [{ id: 'fox-live-toggle', label: 'Fox Live', hint: '查看实时进度', icon: 'network', liveOnly: true }] : []),
  ];
  insertComponent('conversation-tools', views.map(({ id, label, hint, icon }) =>
    `<button id="${id}" class="text-button composer-action session-tools-trigger" type="button" title="${label}&#10;${hint}" aria-label="${label}" aria-expanded="false"><svg class="lucide" aria-hidden="true"><use href="/icons.svg#${icon}"></use></svg></button>`
  ).join(''), 'session-panels');
  const panels = views.map(({ storybook, liveOnly }) => createFlowPanel({ selected, annotations, storybook, liveOnly, realtime }));
  return (key, messages) => {
    for (const panel of panels) panel.sync(key, messages);
  };
}

export function bindConversationEvents(item, onEvent) {
  onEvent('fox-live', event => document.dispatchEvent(new CustomEvent('fox-live', { detail: { id: item.id, ...event } })));
  onEvent('ready', () => document.dispatchEvent(new Event('fox-live-reconnect')));
}
