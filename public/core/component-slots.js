export function insertComponent(slotName, markup, componentId) {
  const slot = document.querySelector(`template[data-component-slot="${slotName}"]`);
  if (!slot || slot.parentElement.querySelector(`[data-component-view="${componentId}"]`)) return;
  // Components supply repository-owned templates. Runtime text is rendered by each component.
  const template = document.createElement('template');
  template.innerHTML = markup;
  for (const node of template.content.children) node.dataset.componentView = componentId;
  slot.after(template.content);
}

export function loadComponentStyle(url) {
  if ([...document.querySelectorAll('link[rel="stylesheet"]')].some(link => link.href === url.href)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = url.href;
  document.head.append(link);
}
