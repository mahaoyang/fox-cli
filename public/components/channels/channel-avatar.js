import { esc } from '../../modules/ui.js';

// Round channel picture; the first character of the name stands in until one is stored.
export function channelAvatar(channel, name) {
  return channel?.avatar
    ? `<img class="channel-avatar" src="${esc(channel.avatar)}" alt="">`
    : `<span class="channel-avatar" aria-hidden="true">${esc([...(name || '?')][0])}</span>`;
}
