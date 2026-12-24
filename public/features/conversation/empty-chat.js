import { $, icon } from '../../ui/dom.js';

export function createEmptyChat(mode) {
  const view = document.createElement('div');
  view.className = 'empty-chat';
  view.dataset.mode = mode;
  if (mode === 'session') {
    view.innerHTML = `<div class="empty-spark">${icon('sparkles')}</div><b>输入消息开始对话</b>`;
    return view;
  }

  const hasAccount = mode === 'start';
  view.classList.add('chat-welcome');
  view.innerHTML = `
    <svg class="welcome-art" viewBox="0 0 240 104" aria-hidden="true"><use href="/welcome.svg#desk"></use></svg>
    <h2>${hasAccount ? '今天想做什么？' : '欢迎使用 Fox CLI'}</h2>
    <p>${hasAccount ? '发送消息即可开始，也可以先选择工作目录。' : '先配置一个账号，开始第一次对话。'}</p>
    <div class="welcome-actions"></div>`;

  function action(label, glyph, target, style) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = style;
    button.innerHTML = icon(glyph);
    button.append(label);
    button.onclick = () => $(target).click();
    view.querySelector('.welcome-actions').append(button);
  }
  if (hasAccount) {
    action('新建会话', 'plus', '#session-tab-new', 'primary-button');
    action('历史会话', 'clock', '#delete-chat', 'secondary-button');
  } else {
    action('配置账号', 'user-round', '#account-open', 'primary-button');
  }
  return view;
}
