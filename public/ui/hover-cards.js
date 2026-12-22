import { uiPixels } from './metrics.js';
// Shared surfaces and viewport positioning for text tips and rich file previews.
export function positionHoverCard(card, anchor) {
  const rect=anchor.getBoundingClientRect(), box=card.getBoundingClientRect();
  const gap=uiPixels('--space-8',card);
  // Vertical lists open tips sideways, so the neighbouring rows stay readable.
  // The doubled gap clears the splitter next to the list.
  if(anchor.closest('[data-hover-side="right"]') && rect.right+gap*2+box.width+gap<=innerWidth) {
    card.style.left=`${rect.right+gap*2}px`;
    card.style.top=`${Math.max(gap,Math.min(rect.top,innerHeight-box.height-gap))}px`;
    return;
  }
  card.style.left=`${Math.max(gap,Math.min(rect.left,innerWidth-box.width-gap))}px`;
  card.style.top=`${Math.max(gap,rect.top-box.height-gap>=gap ? rect.top-box.height-gap : Math.min(rect.bottom+gap,innerHeight-box.height-gap))}px`;
}
// Lines whose fields are separated by tabs line up as columns; other lines stay plain text.
function fillNote(note,text) {
  if(!text.includes('\t'))return void (note.textContent=text);
  note.classList.add('tip-grid');
  for(const line of text.split('\n')) {
    const cells=line.split('\t'),row=document.createElement('span');row.className='tip-row';
    for(const cell of cells) {const span=document.createElement('span');span.textContent=cell;row.append(span);}
    note.append(row);
  }
}
export function initTooltips() {
  const tip=document.createElement('div');tip.id='app-tooltip';tip.className='hover-card text-tooltip hidden';tip.setAttribute('role','tooltip');document.body.append(tip);
  let target=null,text='',timer,described=false;
  function dismiss() {
    clearTimeout(timer);tip.classList.add('hidden');
    if(target) {
      if(described) {const ids=(target.getAttribute('aria-describedby')||'').split(/\s+/).filter(id=>id && id!==tip.id);if(ids.length)target.setAttribute('aria-describedby',ids.join(' '));else target.removeAttribute('aria-describedby');}
    }
    described=false;
  }
  function hide() {
    dismiss();
    if(target?.getAttribute('title')==='') target.setAttribute('title',text);
    target=null;
  }
  function renderText() {
    const shown=text.length>1200 ? text.slice(0,1200)+'…' : text, lead=target.closest('[data-hover-side="right"], [data-hover-lead]') ? shown.indexOf('\n') : -1;
    tip.classList.toggle('has-lead',lead>0);
    if(lead>0) {
      const name=document.createElement('b'),note=document.createElement('small');
      name.textContent=shown.slice(0,lead);fillNote(note,shown.slice(lead+1));
      tip.replaceChildren(name,'\n',note);
    } else tip.textContent=shown;
    positionHoverCard(tip,target);
  }
  function start(node) {
    if(node && node===target)return;
    hide();if(!node || !node.getAttribute('title'))return;
    target=node;text=node.getAttribute('title');node.setAttribute('title','');
    timer=setTimeout(()=>{
      if(!target?.isConnected)return hide();
      // Rich previews take priority; unsupported files retain the path/name tip.
      if(document.querySelector('.hover-card:not(.hidden), .tab-menu:not(.hidden)'))return;
      tip.classList.remove('hidden');renderText();
      const ids=(target.getAttribute('aria-describedby')||'').split(/\s+/).filter(Boolean);described=!ids.includes(tip.id);if(described)target.setAttribute('aria-describedby',[...ids,tip.id].join(' '));
    },550);
  }
  document.addEventListener('pointerover',e=>start(e.target.closest?.('[title]')),true);
  document.addEventListener('pointerout',e=>{if(target && !target.contains(e.relatedTarget))hide();},true);
  document.addEventListener('focusin',e=>{if(e.target.matches(':focus-visible'))start(e.target.closest('[title]'));});
  function cancel() {
    // Keep native hints suppressed until the pointer leaves, even after Escape.
    if(target?.matches(':hover')) dismiss(); else hide();
  }
  document.addEventListener('focusout',cancel);
  document.addEventListener('keydown',cancel,true);document.addEventListener('pointerdown',cancel,true);
  document.addEventListener('scroll',cancel,true);window.addEventListener('blur',hide);window.addEventListener('resize',cancel);
  const observer=new MutationObserver(()=>{
    if(!target)return;
    if(!target.isConnected || !target.hasAttribute('title'))return hide();
    // Startup renders can rewrite the title while the pointer stays still.
    const next=target.getAttribute('title');
    if(!next)return;
    target.setAttribute('title','');
    if(next===text)return;
    text=next;
    if(!tip.classList.contains('hidden'))renderText();
  });
  observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['title']});
  // The first pointerover may have fired before the module graph loaded.
  const hovered=document.querySelectorAll(':hover');
  start(hovered[hovered.length-1]?.closest('[title]'));
  return hide;
}
