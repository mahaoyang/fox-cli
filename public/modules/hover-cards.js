import { uiPixels } from './ui-metrics.js';
// Shared surfaces and viewport positioning for text tips and rich file previews.
export function positionHoverCard(card, anchor) {
  const rect=anchor.getBoundingClientRect(), box=card.getBoundingClientRect();
  const gap=uiPixels('--space-8',card);
  card.style.left=`${Math.max(gap,Math.min(rect.left,innerWidth-box.width-gap))}px`;
  card.style.top=`${Math.max(gap,rect.top-box.height-gap>=gap ? rect.top-box.height-gap : Math.min(rect.bottom+gap,innerHeight-box.height-gap))}px`;
}
export function initTooltips() {
  const tip=document.createElement('div');tip.id='app-tooltip';tip.className='hover-card text-tooltip hidden';tip.setAttribute('role','tooltip');document.body.append(tip);
  let target=null,text='',timer,described=false;
  function hide() {
    clearTimeout(timer);tip.classList.add('hidden');
    if(target) {
      if(target.getAttribute('title')==='') target.setAttribute('title',text);
      if(described) {const ids=(target.getAttribute('aria-describedby')||'').split(/\s+/).filter(id=>id && id!==tip.id);if(ids.length)target.setAttribute('aria-describedby',ids.join(' '));else target.removeAttribute('aria-describedby');}
    }
    target=null;described=false;
  }
  function start(node) {
    if(node===target)return;
    hide();if(!node || !node.getAttribute('title'))return;
    target=node;text=node.getAttribute('title');node.setAttribute('title','');
    timer=setTimeout(()=>{
      if(!target?.isConnected)return hide();
      // Rich previews take priority; unsupported files retain the path/name tip.
      if(document.querySelector('.hover-card:not(.hidden)'))return;
      const current=target.getAttribute('title');if(current)text=current;
      tip.textContent=text.length>1200 ? text.slice(0,1200)+'…' : text;
      tip.classList.remove('hidden');positionHoverCard(tip,target);
      const ids=(target.getAttribute('aria-describedby')||'').split(/\s+/).filter(Boolean);described=!ids.includes(tip.id);if(described)target.setAttribute('aria-describedby',[...ids,tip.id].join(' '));
    },550);
  }
  document.addEventListener('pointerover',e=>start(e.target.closest?.('[title]')));
  document.addEventListener('pointerout',e=>{if(target && !target.contains(e.relatedTarget))hide();});
  document.addEventListener('focusin',e=>{if(e.target.matches(':focus-visible'))start(e.target.closest('[title]'));});
  document.addEventListener('focusout',hide);
  document.addEventListener('keydown',hide,true);document.addEventListener('pointerdown',hide,true);
  document.addEventListener('scroll',hide,true);window.addEventListener('blur',hide);window.addEventListener('resize',hide);
  // Rerenders and changing status text must not leave detached or stale tips behind.
  const observer=new MutationObserver(()=>{if(target && (!target.isConnected || target.getAttribute('title')))hide();});
  observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['title']});
  return hide;
}
