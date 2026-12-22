import { browserPreference, rememberBrowserPreference } from '../../core/preferences.js';

// The left column always holds the session list; an open panel needs its own room beside it.
const DEFAULT_INDENT = 200, MIN_INDENT = { empty: 132, flow: 490 };

// Own the separator, ratio persistence and legacy pixel migration together.
export function initChatSplitter({ transcript, alignRail }) {
  let savedChatRatio = Number(browserPreference('chat-split-ratio'));
  if (!(savedChatRatio > 0 && savedChatRatio < 1)) savedChatRatio = null;
  const legacyIndent = Number(browserPreference('chat-indent')) || DEFAULT_INDENT;
  let hasCustomSplit = savedChatRatio !== null || legacyIndent !== DEFAULT_INDENT;
  function setChatIndent(value) {
    const width = transcript.clientWidth;
    if (!width) return;
    const max = Math.max(20, width - 100);
    const min = Math.min(transcript.classList.contains('flow-open') ? Math.min(MIN_INDENT.flow, Math.max(350, width * .6)) : MIN_INDENT.empty, max);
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
    saveChatIndent(event.key === 'Home' ? DEFAULT_INDENT : parseFloat(transcript.style.getPropertyValue('--chat-indent')) + (event.key === 'ArrowLeft' ? -4 : 4));
  });
  new ResizeObserver(() => {
    if (!transcript.clientWidth) return;
    // Convert the old pixel preference once; resizing must never overwrite the ratio.
    if (savedChatRatio === null) saveChatIndent(legacyIndent, false);
    else setChatIndent(savedChatRatio * transcript.clientWidth);
  }).observe(transcript);
}
