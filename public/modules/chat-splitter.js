import { browserPreference, rememberBrowserPreference } from './preferences.js';

const MIN_INDENT = { empty: 20, queue: 270, flow: 350 };

// Own the separator, ratio persistence and legacy pixel migration together.
export function initChatSplitter({ transcript, alignRail }) {
  let savedChatRatio = Number(browserPreference('chat-split-ratio'));
  if (!(savedChatRatio > 0 && savedChatRatio < 1)) savedChatRatio = null;
  const legacyIndent = Number(browserPreference('chat-indent')) || 28;
  let hasCustomSplit = savedChatRatio !== null || legacyIndent !== 28;
  function setChatIndent(value) {
    const width = transcript.clientWidth;
    if (!width) return;
    const max = Math.max(20, width - 100);
    const queueVisible = transcript.querySelector('.prompt-queue:not(.hidden)');
    const min = Math.min(transcript.classList.contains('flow-open') ? MIN_INDENT.flow : queueVisible ? MIN_INDENT.queue : MIN_INDENT.empty, max);
    const indent = Math.max(min, Math.min(max, value));
    transcript.style.setProperty('--chat-indent', `${indent}px`);
    alignRail.setAttribute('aria-valuemin', '0');
    alignRail.setAttribute('aria-valuemax', '100');
    alignRail.setAttribute('aria-valuenow', String(Math.round(indent / width * 100)));
    alignRail.setAttribute('aria-valuetext', `左侧 ${Math.round(indent / width * 100)}%，会话 ${Math.round((1 - indent / width) * 100)}%`);
    return indent;
  }
  function saveChatIndent(value, custom = true) {
    const indent = setChatIndent(value);
    if (indent === undefined) return;
    hasCustomSplit ||= custom;
    savedChatRatio = indent / transcript.clientWidth;
    if (hasCustomSplit) rememberBrowserPreference('chat-split-ratio', savedChatRatio);
  }
  transcript.addEventListener('workspace-open', () => {
    if (!transcript.classList.contains('flow-open')) return;
    if (!hasCustomSplit) saveChatIndent(transcript.clientWidth * .4);
    else setChatIndent(savedChatRatio * transcript.clientWidth);
  });
  alignRail.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault(); alignRail.setPointerCapture(event.pointerId);
    alignRail.classList.add('dragging');
  });
  alignRail.addEventListener('pointermove', event => {
    if (alignRail.hasPointerCapture(event.pointerId)) saveChatIndent(event.clientX - transcript.getBoundingClientRect().left);
  });
  for (const type of ['pointerup', 'pointercancel']) alignRail.addEventListener(type, event => {
    if (alignRail.hasPointerCapture(event.pointerId)) alignRail.releasePointerCapture(event.pointerId);
    alignRail.classList.remove('dragging');
  });
  alignRail.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home'].includes(event.key)) return;
    event.preventDefault();
    saveChatIndent(event.key === 'Home' ? 28 : parseFloat(transcript.style.getPropertyValue('--chat-indent')) + (event.key === 'ArrowLeft' ? -4 : 4));
  });
  const queue = transcript.querySelector('.prompt-queue');
  if (queue) new MutationObserver(() => {
    setChatIndent(savedChatRatio === null ? legacyIndent : savedChatRatio * transcript.clientWidth);
  }).observe(queue, { attributes: true, attributeFilter: ['class'] });
  new ResizeObserver(() => {
    if (!transcript.clientWidth) return;
    // Convert the old pixel preference once; resizing must never overwrite the ratio.
    if (savedChatRatio === null) saveChatIndent(legacyIndent, false);
    else setChatIndent(savedChatRatio * transcript.clientWidth);
  }).observe(transcript);
}
