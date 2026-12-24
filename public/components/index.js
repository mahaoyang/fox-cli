import { api } from '../core/api.js';
import { registerMarkdownExtension } from '../ui/markdown.js';
import { insertComponent } from '../core/component-slots.js';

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
  const enabled = id => ['featurize', 'search-console'].includes(id) ? availability?.[id] === true : availability?.[id] !== false;
  const views = {
    storybook: availability?.storybook === true,
    flow: availability?.flow === true,
    realtime: availability?.['fox-live'] === true,
  };
  const optional = (id, initialize) => enabled(id) ? load(id, initialize) : undefined;
  const [channels, cloudSettings, panels, rates, credits] = await Promise.all([
    optional('channel-bridge', () => import('./channels/channels.js')),
    (enabled('compshare') || enabled('xiangongyun') || enabled('fish-audio') || enabled('elevenlabs') || enabled('featurize') || enabled('github-radar') || enabled('search-console')) && load('cloud-tool-settings', () => import('./cloud-tools/cloud-tool-settings.js')),
    Object.values(views).some(Boolean) && load('session-panels', () => import('./session-panels/session-panels.js')),
    optional('model-pricing', () => import('./model-pricing/model-pricing.js')),
    optional('account-usage', () => import('./account-usage/credits.js')),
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

  let panelsMounted = false;
  return {
    pricing: rates && initialize('model-pricing', () => rates.createPricing(credits?.accountUsage.read)),
    accountUsage: credits?.accountUsage,
    bindMountContext: channels && (options => initialize('channel-mount', () => channels.bindChannelMount(options))),
    mountConversation(options) {
      if (!panels) return;
      return initialize('session-panels', () => {
        const sync = panels.mountPanels({ ...options, ...views });
        if (sync) {
          registerMarkdownExtension(panels.panelMarkdown(views));
          panelsMounted = true;
        }
        return sync;
      });
    },
    bindConversationEvents(item, onEvent) {
      if (panelsMounted && views.realtime) panels.bindConversationEvents(item, onEvent);
    },
    mountUsage(options) {
      if (!credits) return;
      return initialize('account-usage', () => {
        insertComponent('composer-usage', '<button id="credit-usage" class="text-button" title="额度&#10;选择配置后显示">—</button>', 'account-usage');
        insertComponent('session-usage', '<span id="session-credits" class="session-credits hidden"></span>', 'session-credits');
        return credits.createCredits(options);
      });
    },
    initialize({ $, toast }) {
      if (channels) initialize(['channel-actions', 'channel-dialogs'], () => channels.setupChannels({ $, toast, fishAudio: enabled('fish-audio'), elevenLabs: enabled('elevenlabs') }));
      if (cloudSettings) initialize('cloud-tool-settings', () => cloudSettings.bindCloudToolSettings($, enabled));
    },
  };
}
