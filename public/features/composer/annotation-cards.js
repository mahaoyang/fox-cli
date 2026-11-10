import { renderAttachment } from '../../modules/attachment-view.js';
import { citeToken } from '../../../shared/contracts/flow-cites.js';

// Stateless card view: editing and removal are delegated to the owning resource.
export function createAnnotationCards(items, { edit, remove }) {
  return items.filter(item => item.instruction.trim()).map(item => {
    const template = document.createElement('template');
    template.innerHTML = renderAttachment(citeToken({ title: item.graph, items: [item] }));
    const card = template.content.firstElementChild;
    card.dataset.annotationProjection = item.id;
    card.tabIndex = 0;
    const removeCard = () => remove(item.id);
    card.addEventListener('annotationremove', removeCard);
    card.onclick = event => { event.stopPropagation(); edit(item); };
    card.onkeydown = event => {
      if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); edit(item); }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault(); event.stopPropagation(); removeCard();
      }
    };
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'annotation-remove';
    button.setAttribute('aria-label', '移除批注');
    button.textContent = '×';
    button.onclick = event => { event.stopPropagation(); removeCard(); };
    card.append(button);
    return card;
  });
}
