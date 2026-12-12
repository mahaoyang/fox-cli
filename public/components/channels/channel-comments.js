import { api } from '../../modules/api.js';

export function bindChannelComments(modal, parent) {
  const list = modal.querySelector('[data-comments-list]');
  const context = modal.querySelector('[data-comments-context]');
  const status = modal.querySelector('[data-comments-status]');
  const more = modal.querySelector('[data-more-comments]');
  const closeButton = modal.querySelector('[data-close-comments]');
  let active;
  const pendingWrites = new Set();
  const unseenWrites = new Set();

  const element = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };

  function close() {
    if (!active) return false;
    const { opener, reads } = active;
    reads.abort();
    active = undefined;
    modal.classList.add('hidden');
    parent.inert = false;
    list.replaceChildren();
    opener.focus();
    return true;
  }

  async function readPage(endpoint, token, signal) {
    const query = token ? '?' + new URLSearchParams({ pageToken: token }) : '';
    return api(endpoint + query, 'GET', undefined, { timeout: 65000, retry: false, signal });
  }

  function renderComment(comment, owner) {
    const article = element('article', '', 'channel-comment');
    const author = comment.author || 'YouTube 用户';
    const own = comment.author_channel_id === owner ? ' · 本频道' : '';
    const date = comment.published_at ? ' · ' + comment.published_at.slice(0, 10) : '';
    article.append(
      element('div', author + own + date, 'channel-comment-author'),
      element('p', comment.text, 'channel-comment-text'),
    );
    return article;
  }

  function renderThread(thread, view) {
    const article = renderComment(thread, view.owner);
    const endpoint = view.base + '/comments/' + encodeURIComponent(thread.id) + '/replies';
    const children = element('div', '', 'channel-comment-replies');
    const feedback = element('div', '', 'settings-note');
    feedback.setAttribute('role', 'status');
    const loadReplies = element('button', `查看回复（${thread.reply_count}）`, 'compact-action');
    loadReplies.type = 'button';
    loadReplies.hidden = !thread.reply_count;
    let token = '';
    let needsRefresh = unseenWrites.has(endpoint);
    let send;
    let input;
    if (needsRefresh) {
      loadReplies.hidden = false;
      loadReplies.textContent = '刷新回复';
    }
    const seen = new Set();
    const appendReply = reply => {
      if (seen.has(reply.id)) return;
      seen.add(reply.id);
      children.append(renderComment(reply, view.owner));
    };
    loadReplies.onclick = async () => {
      loadReplies.disabled = true;
      feedback.textContent = '正在读取回复…';
      if (pendingWrites.has(endpoint)) {
        feedback.textContent = '这条评论已有回复正在发送';
        loadReplies.disabled = false;
        return;
      }
      const checking = needsRefresh || unseenWrites.has(endpoint);
      try {
        const page = await readPage(endpoint, checking ? '' : token, view.reads.signal);
        if (active !== view) return;
        page.comments.forEach(appendReply);
        token = page.next_page_token;
        loadReplies.hidden = !token;
        loadReplies.textContent = '加载更多回复';
        if (checking) {
          needsRefresh = false;
          unseenWrites.delete(endpoint);
          if (send) send.disabled = false;
        }
        feedback.textContent = checking ? '请核对已有回复，再决定是否重新发送。'
          : children.childElementCount ? '' : '暂无可查看的回复';
      } catch (error) {
        if (active === view) feedback.textContent = error.message;
      } finally {
        loadReplies.disabled = false;
      }
    };
    article.append(children, loadReplies);
    if (thread.can_reply) {
      const reply = element('button', '回复', 'compact-action');
      reply.type = 'button';
      const form = element('form', '', 'channel-comment-form');
      form.hidden = true;
      input = element('textarea');
      input.rows = 3;
      input.maxLength = 10000;
      input.required = true;
      input.setAttribute('aria-label', `回复 ${thread.author || '评论'}`);
      send = element('button', `以${view.channelName}身份发送`, 'compact-action');
      send.type = 'submit';
      send.disabled = needsRefresh;
      form.append(input, send);
      reply.onclick = () => {
        form.hidden = !form.hidden;
        if (!form.hidden) input.focus();
      };
      form.onsubmit = async event => {
        event.preventDefault();
        const text = input.value.trim();
        if (!text || send.disabled || needsRefresh) return;
        if (pendingWrites.has(endpoint)) {
          feedback.textContent = '这条评论已有回复正在发送';
          return;
        }
        function requireRefresh() {
          needsRefresh = true;
          unseenWrites.add(endpoint);
          loadReplies.hidden = false;
          loadReplies.textContent = '刷新回复';
        }
        if (unseenWrites.has(endpoint)) {
          requireRefresh();
          send.disabled = true;
          feedback.textContent = '请先刷新并核对已有回复';
          return;
        }
        pendingWrites.add(endpoint);
        send.disabled = input.disabled = true;
        feedback.textContent = '正在发送…';
        try {
          const posted = await api(endpoint, 'POST', { text });
          if (active !== view) {
            unseenWrites.add(endpoint);
            return;
          }
          appendReply(posted);
          input.value = '';
          form.hidden = true;
          feedback.textContent = '已发送';
        } catch (error) {
          if (error.code === 'REPLY_UNCONFIRMED' || error instanceof TypeError) requireRefresh();
          if (active === view) feedback.textContent = error.message;
        } finally {
          pendingWrites.delete(endpoint);
          send.disabled = needsRefresh;
          input.disabled = false;
        }
      };
      article.append(reply, form);
    }
    article.append(feedback);
    return article;
  }

  async function load() {
    const view = active;
    if (!view || more.disabled) return;
    more.disabled = true;
    status.textContent = '正在读取评论…';
    try {
      const page = await readPage(view.endpoint, view.token, view.reads.signal);
      if (active !== view) return;
      view.owner = page.youtube_channel_id;
      for (const thread of page.comments) {
        if (view.seen.has(thread.id)) continue;
        view.seen.add(thread.id);
        list.append(renderThread(thread, view));
      }
      view.token = page.next_page_token;
      more.classList.toggle('hidden', !view.token);
      more.textContent = '加载更多';
      status.textContent = list.childElementCount ? '' : '暂无评论';
    } catch (error) {
      if (active !== view) return;
      status.textContent = error.message;
      more.textContent = '重试';
      more.classList.remove('hidden');
    } finally {
      if (active === view) more.disabled = false;
    }
  }

  more.onclick = load;
  closeButton.onclick = close;
  modal.querySelector('.modal-backdrop').onclick = close;
  return {
    close,
    open({ channelId, videoId, title, channelName, opener }) {
      const base = '/api/channels/' + encodeURIComponent(channelId);
      active?.reads.abort();
      active = { reads: new AbortController(), base, channelName, opener, endpoint: base + '/videos/' + encodeURIComponent(videoId) + '/comments', token: '', seen: new Set() };
      context.textContent = channelName + ' · ' + title;
      list.replaceChildren();
      more.disabled = false;
      more.classList.add('hidden');
      parent.inert = true;
      modal.classList.remove('hidden');
      closeButton.focus();
      void load();
    },
  };
}
