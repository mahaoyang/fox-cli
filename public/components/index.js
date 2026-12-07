import { api } from '../modules/api.js';
import { registerMarkdownExtension } from '../output.js';
import { insertComponent } from './view-slots.js';

function reportComponentError(id, error) {
  console.error(`组件 ${id} 初始化失败：`, error);
}

async function load(id, initialize) {
  try {
    return await initialize();
  } catch (error) {
    reportComponentError(id, error);
  }
}

export async function loadComponents() {
  const availability = await api('/api/components', 'GET', undefined, { timeout: 1500, retry: false }).catch(() => ({}));
  const enabled = id => availability?.[id] !== false;
  const views = {
    storybook: availability?.storybook === true,
    flow: availability?.flow === true,
    realtime: availability?.['fox-live'] === true,
  };
  const optional = (id, initialize) => enabled(id) ? load(id, initialize) : undefined;
  const [channelMount, channelView, cloudSettings, panels, rates, credits] = await Promise.all([
    optional('channel-bridge', () => import('./channel-mount.js')),
    optional('channel-bridge', () => import('../modules/channels.js')),
    (enabled('compshare') || enabled('xiangongyun')) && load('cloud-tool-settings', () => import('./cloud-tool-settings.js')),
    Object.values(views).some(Boolean) && load('session-panels', () => import('./session-panels.js')),
    optional('model-pricing', () => import('./model-pricing.js')),
    optional('account-usage', () => import('../features/usage/credits.js')),
  ]);

  function initialize(id, setup) {
    try {
      return setup();
    } catch (error) {
      // Keep partially mounted controls out of the UI if their initialization failed.
      for (const view of [id].flat()) {
        for (const element of document.querySelectorAll(`[data-component-view="${view}"]`)) element.remove();
      }
      reportComponentError(id, error);
    }
  }

  return {
    pricing: rates?.pricing,
    accountUsage: credits?.accountUsage,
    bindMountContext: channelMount && (options => initialize('channel-mount', () => channelMount.bindChannelMount(options))),
    mountConversation(options) {
      if (!panels) return;
      const sync = initialize('session-panels', () => panels.mountPanels({ ...options, ...views }));
      if (sync) registerMarkdownExtension(panels.panelMarkdown(views));
      return sync;
    },
    bindConversationEvents: panels && views.realtime ? panels.bindConversationEvents : undefined,
    mountUsage(options) {
      if (!credits) return;
      return initialize('account-usage', () => {
        insertComponent('composer-usage', '<button id="credit-usage" class="text-button" title="选择配置后显示用量">—</button>', 'account-usage');
        insertComponent('session-usage', '<span id="session-credits" class="session-credits hidden"></span>', 'account-usage');
        return credits.createCredits(options);
      });
    },
    initialize({ $, toast }) {
      if (channelView) initialize(['channel-actions', 'channel-dialogs'], () => channelView.setupChannels({ $, toast }));
      if (cloudSettings) initialize('cloud-tool-settings', () => cloudSettings.bindCloudToolSettings($, enabled));
    },
  };
}
