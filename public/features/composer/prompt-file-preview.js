import { readFlowInstruction, flowInstructionLabel } from '../../../shared/contracts/flow-instruction.js';
import { positionHoverCard } from '../../ui/hover-cards.js';
import { api } from '../../core/api.js';

// Shared hover lifecycle for composer and conversation attachment chips.
export function initPromptFilePreview({ input, selected }) {
  const preview = document.createElement('div'); preview.className = 'hover-card file-preview hidden'; preview.setAttribute('role','tooltip'); document.body.append(preview);
  let hover = null, previewTimer, previewRequest = 0;
  function hidePreview() { clearTimeout(previewTimer); ++previewRequest; hover = null; preview.classList.add('hidden'); preview.replaceChildren(); }
  document.addEventListener('pointerover', event => {
    const chip = event.target.closest('.prompt-file'); if (!chip || chip === hover) return;
    hidePreview(); hover = chip;
    if (chip.dataset.kind === 'folder' || /^⟦框图修改:/.test(chip.dataset.token || '')) return;
    const instruction = chip.dataset.kind === 'instruction';
    const item = selected(), sid = item?.sessionId, context = `${item?.id}:${sid}`, request = ++previewRequest;
    if (!instruction && !item?.sessionId) return;
    previewTimer = setTimeout(async () => {
      try {
        const value = instruction ? readFlowInstruction(chip.dataset.token.slice(6, -1)) : null;
        const data = value ? { kind: 'text', name: flowInstructionLabel(value), size: new TextEncoder().encode(value.text).length, path: '一次性指令 · 发送时展开 · 迁移与搜索时滤除', text: value.text } : await api(`/api/instances/${item.id}/files?sessionId=${encodeURIComponent(sid)}&preview=${encodeURIComponent(chip.dataset.token)}`);
        if (request !== previewRequest || !chip.isConnected || context !== `${selected()?.id}:${selected()?.sessionId}` || !['image','text'].includes(data.kind)) return;
        const header = document.createElement('div'); header.className = 'file-preview-header';
        const name = document.createElement('b'); name.textContent = data.name;
        const size = document.createElement('span'); size.textContent = data.size < 1024 ? `${data.size} B` : data.size < 1048576 ? `${(data.size / 1024).toFixed(1)} KB` : `${(data.size / 1048576).toFixed(1)} MB`;
        header.title = data.name;
        header.append(name,size);
        const path = document.createElement('div'); path.className = 'file-preview-path';
        const pathText = document.createElement('span'); pathText.textContent = data.path || chip.dataset.path || data.name;
        path.title = pathText.textContent; path.append(pathText);
        preview.replaceChildren(header, path);
        if (data.sha256) {
          const hash = document.createElement('small');
          hash.textContent = 'SHA-256 · ' + data.sha256.slice(0, 12);
          preview.append(hash);
        }
        if (data.kind === 'image') {
          const img = document.createElement('img'); img.alt = data.name; img.src = `data:${data.mime};base64,${data.data}`;
          img.onerror = hidePreview; preview.append(img);
        } else {
          const text = document.createElement('pre'); text.textContent = data.text || '（空文件）'; preview.append(text);
          if(data.truncated) {const more=document.createElement('small');more.textContent='仅显示开头片段…';preview.append(more);}
        }
        preview.classList.remove('hidden');
        path.classList.toggle('is-overflowing', pathText.getBoundingClientRect().width > path.clientWidth);
        positionHoverCard(preview,chip);
      } catch { if (request === previewRequest) hidePreview(); }
    }, 260);
  });
  document.addEventListener('pointerout', event => {if(hover && !hover.contains(event.relatedTarget)) hidePreview();});
  input.addEventListener('promptchange',hidePreview); window.addEventListener('blur',hidePreview);
  input.addEventListener('input',hidePreview); input.addEventListener('blur',hidePreview);
  input.addEventListener('scroll',hidePreview); window.addEventListener('resize',hidePreview); document.addEventListener('scroll',hidePreview,true);
}
