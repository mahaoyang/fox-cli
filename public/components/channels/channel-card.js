import { esc } from '../../ui/dom.js';
import { PLATFORM_LABELS } from './platform-keys.js';
import { channelAvatar } from './channel-avatar.js';
import { voiceForm } from './channel-voice.js';
import { proxyForm } from './channel-proxy.js';

export function channelCard(ch, { id, episodePage, playlists, proxyOpen, voiceOpen, fishAudio, elevenLabs }) {
  const authJob = ch.authJob;
  const isPending = authJob?.status === 'pending';
  const episodes = episodePage?.rows;
  const proxy = ch.proxy;
  const voice = ch.voice;
  const needsProxy = !ch.oauth_token_path && (!proxy?.configured || !proxy.enabled);

  return `
    <div class="channel-card" data-channel-id="${esc(id)}">
      <div class="channel-card-head">
        <div class="channel-card-info">
          <div class="channel-card-title">
            ${channelAvatar(ch, ch.name || id)}
            <b title="${esc([id, ch.youtube_channel_id !== id && ch.youtube_channel_id, ch.language].filter(Boolean).join(' · '))}">${esc(ch.name || id)}</b>
            <span class="status-badge">${esc(PLATFORM_LABELS[ch.platform] || ch.platform || 'YouTube')}</span>
            <span class="status-badge ${ch.authorized ? 'ok' : 'warn'}">${ch.status === 'archived' ? '已归档' : ch.status === 'disconnected' ? '已失联' : ch.authorized ? '已授权' : '未授权'}</span>
            ${proxy?.configured ? `<span class="status-badge ${proxy.enabled ? 'ok' : 'warn'}" title="${esc(proxy.label || '')}">代理${proxy.enabled ? '已开' : '已停'}</span>` : ''}
            ${(voice?.voiceId || voice?.referenceId) ? `<span class="status-badge ok" title="${esc(voice.provider === 'elevenlabs' ? 'ElevenLabs' : 'Fish Audio')}: ${esc(voice.voiceId || voice.referenceId)}">音色</span>` : ''}
          </div>
        </div>
        <div class="channel-card-actions">
          <button class="compact-action" data-action="rename" data-id="${esc(id)}" ${isPending ? 'disabled' : ''}>改名</button>
          ${ch.authorized ? `<button class="compact-action" data-action="sync" data-id="${esc(id)}" title="立即拉取最近 50 条公开视频，只更新本地记忆">同步往期</button>` : ''}
          <button class="compact-action" data-action="episodes" data-id="${esc(id)}" title="查看已同步的往期视频记忆">${episodes ? '收起' : '记忆'}</button>
          ${ch.authorized ? `<button class="compact-action" data-action="playlists" data-id="${esc(id)}" title="管理频道播放列表">${playlists ? '收起列表' : '播放列表'}</button>` : ''}
          <button type="button" class="compact-action" data-action="languages" data-id="${esc(id)}">字幕与翻译</button>
          <button class="compact-action" data-action="goto-assets" data-id="${esc(id)}" title="查看该频道 IP 素材">素材</button>
          ${(fishAudio || elevenLabs) ? `<button class="compact-action" data-action="voice-toggle" data-id="${esc(id)}" title="配置频道配音音色">音色</button>` : ''}
          <button class="compact-action" data-action="proxy-toggle" data-id="${esc(id)}" title="配置频道代理">${needsProxy ? '先配置代理' : '代理'}</button>
          ${needsProxy || isPending ? '' : `<button class="compact-action" data-action="auth" data-id="${esc(id)}" title="${ch.authorized ? '重新进行 OAuth 授权' : '进行 OAuth 授权登录'}">${ch.authorized ? '重授' : '授权'}</button>`}
          ${ch.authorized ? `<button class="compact-action" data-action="verify" data-id="${esc(id)}">检查授权</button>` : ''}
          ${ch.status === 'archived'
            ? `<button class="compact-action danger" data-action="purge" data-id="${esc(id)}">永久清理</button>`
            : `<button class="compact-action" data-action="delete" data-id="${esc(id)}">解绑并归档</button>`}
        </div>
      </div>
      ${playlists ? `
        <div class="channel-episodes">
          <div class="channel-proxy-row" style="margin-bottom:8px">
            <input type="text" data-playlist-title="${esc(id)}" placeholder="新建播放列表标题" />
            <select data-playlist-privacy="${esc(id)}" class="channel-inline-select">
              <option value="public">公开</option>
              <option value="unlisted">不公开列出</option>
              <option value="private">私享</option>
            </select>
            <button class="compact-action" data-action="playlist-create" data-id="${esc(id)}">新建</button>
            <button class="compact-action" data-action="playlist-refresh" data-id="${esc(id)}" title="从 YouTube 重新拉取播放列表并更新缓存">刷新</button>
          </div>
          ${playlists.length ? playlists.map(pl => `
            <div class="channel-episode-item">
              <span><b>${esc(pl.title)}</b>${(pl.is_podcast || pl.podcast_status === 'enabled') ? ' <span class="playlist-kind-badge">播客</span>' : ''} · <code>${esc(pl.id)}</code> · ${pl.item_count ?? 0} 个视频</span>
              <span style="display:inline-flex;gap:6px;flex-shrink:0">
                <button class="compact-action" data-action="playlist-copy" data-id="${esc(id)}" data-playlist-id="${esc(pl.id)}">复制ID</button>
                <button class="compact-action danger" data-action="playlist-delete" data-id="${esc(id)}" data-playlist-id="${esc(pl.id)}">删除</button>
              </span>
            </div>
          `).join('') : '<p class="settings-note" style="margin:4px 0">该频道还没有播放列表。</p>'}
        </div>
      ` : ''}
      ${voiceOpen ? voiceForm(id, voice, { fishAudio, elevenLabs }) : ''}
      ${proxyOpen ? proxyForm(id, proxy) : ''}
      ${isPending ? `
        <div class="channel-auth-box">
          <div><b>复制链接到浏览器完成授权</b></div>
          ${authJob.authUrl ? `<input class="channel-auth-url" aria-label="授权链接" type="text" readonly value="${esc(authJob.authUrl)}">` : '<span class="settings-note">正在生成授权链接…</span>'}
          <div class="channel-actions-row" style="margin-top:0">
            ${authJob.authUrl ? `<button class="secondary-button small" data-action="copy-auth" data-url="${esc(authJob.authUrl)}">复制授权链接</button>` : ''}
            <button class="outline-button small" data-action="cancel-auth" data-id="${esc(id)}">取消授权</button>
          </div>
        </div>
      ` : ''}
      ${authJob?.status === 'error' && authJob.error ? `<div class="form-error">${esc(authJob.error)}</div>` : ''}
      ${episodes ? `
        <div class="channel-episodes">
          <div class="channel-episodes-summary">
            <span>已同步 <b>${episodes.length}</b> 条往期视频</span>
            ${ch.youtube_channel_id ? `<span>频道 ID: <code>${esc(ch.youtube_channel_id)}</code></span>` : ''}
            ${ch.language ? `<span>语言: ${esc(ch.language)}</span>` : ''}
            ${ch.last_synced_at ? `<span>往期同步 ${esc(new Date(ch.last_synced_at).toLocaleString())}</span>` : ''}
          </div>
          ${episodes.length
            ? episodes.map(ep => {
              const metaParts = [];
              if (ep.published_at) metaParts.push(String(ep.published_at).slice(0, 10));
              if (ep.status) metaParts.push(ep.status);
              if (ep.views != null) metaParts.push(`${ep.views} 播放`);
              if (ep.likes != null) metaParts.push(`${ep.likes} 赞`);
              if (ep.comments != null) metaParts.push(`${ep.comments} 评`);
              if (ep.youtube_video_id) metaParts.push(ep.youtube_video_id);
              const tags = Array.isArray(ep.tags) ? ep.tags : [];
              return `
                <div class="channel-episode-item is-detailed">
                  <div class="channel-episode-main">
                    <b>${esc(ep.title || ep.youtube_video_id || '(无标题)')}</b>
                    ${ep.summary || ep.description ? `<div class="channel-episode-desc">${esc(String(ep.summary || ep.description).slice(0, 140))}</div>` : ''}
                    ${tags.length ? `<div class="channel-episode-tags">${tags.slice(0, 6).map(t => `<span class="status-badge">${esc(t)}</span>`).join('')}</div>` : ''}
                  </div>
                  <span class="channel-episode-meta">${esc(metaParts.join(' · '))}</span>
                  ${ep.id ? `<button type="button" class="compact-action" data-action="languages" data-id="${esc(id)}" data-episode="${esc(ep.id)}" title="仅为本期设置字幕与翻译">字幕与翻译</button>` : ''}
                  ${ch.authorized && ep.youtube_video_id ? `<button type="button" class="compact-action" data-action="video-comments" data-id="${esc(id)}" data-video-id="${esc(ep.youtube_video_id)}">评论</button>` : ''}
                </div>
              `;
            }).join('')
            : '<span class="settings-note">暂无往期记录，可点击「同步往期」拉取。</span>'}
          ${episodePage.hasMore ? `<button type="button" class="compact-action" data-action="more-episodes" data-id="${esc(id)}">加载更早视频</button>` : ''}
        </div>
      ` : ''}
    </div>
  `;
}
