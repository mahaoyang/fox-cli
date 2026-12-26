import path from 'node:path';
import { createAgentEnvironment, realUserHome } from '../infrastructure/processes/agent-env.mjs';
import { findEpisodePath } from '../infrastructure/tools/episode-path.mjs';
import { createToolsService } from '../infrastructure/tools/index.mjs';
import { loadOptionalComponent } from './optional-component.mjs';

async function createBridge({ ROOT, DATA, runtimes }) {
  const [service, routes, tools] = await Promise.all([
    import('../infrastructure/components/channel-bridge/index.mjs'),
    import('../transport/channels.mjs'),
    import('../infrastructure/components/channel-bridge/tool.mjs'),
  ]);
  let documentsReady = false;
  try {
    tools.publishChannelDocuments(DATA);
    documentsReady = true;
  } catch (error) {
    console.error('Channel documents could not be published:', error?.code || error?.name);
  }
  const documentState = { documentsReady };
  const channelBridge = service.createChannelBridgeService({ ROOT, DATA, runtimes });
  return {
    route: routes.createChannelsRoutes({ channelBridge }),
    describe: () => tools.describeChannelBridge(DATA, documentState),
    mount: tools.createChannelMountAdapter(DATA, documentState, channelBridge),
  };
}

// Registration order is also the order of the built-in tool catalog.
function toolFactories({ ROOT, DATA, runtimes }) {
  return {
    'local-env': async () => (await import('../infrastructure/components/local-env.mjs')).createLocalEnvComponent({ ROOT }),
    'image-cli': async () => (await import('../infrastructure/components/image-cli.mjs')).createImageCliComponent({ ROOT }),
    compshare: async () => (await import('../infrastructure/components/compshare-cli.mjs')).createCompshareComponent({ ROOT, DATA }),
    xiangongyun: async () => (await import('../infrastructure/components/xiangongyun.mjs')).createXiangongyunComponent({ ROOT, DATA }),
    'fish-audio': async () => (await import('../infrastructure/components/fish-audio.mjs')).createFishAudioComponent({ ROOT, DATA }),
    elevenlabs: async () => (await import('../infrastructure/components/elevenlabs/index.mjs')).createElevenLabsComponent({ ROOT, DATA, runtimes }),
    featurize: async () => (await import('../infrastructure/components/featurize.mjs')).createFeaturizeComponent({ ROOT }),
    'media-postprocess': async () => (await import('../infrastructure/components/media-postprocess.mjs')).createMediaPostprocessComponent({ ROOT, DATA }),
    'github-radar': async () => {
      const { createGithubRadarComponent } = await import('../infrastructure/components/github-radar.mjs');
      const directory = path.join(realUserHome(), 'workspace', 'github-radar');
      return createGithubRadarComponent({ DATA, directory });
    },
    'search-console': async () => (await import('../infrastructure/components/search-console/index.mjs')).createSearchConsoleComponent({ ROOT, DATA }),
  };
}

export async function registerComponents(options, factories = toolFactories(options)) {
  const { DATA } = options;
  const [bridge, registrations] = await Promise.all([
    loadOptionalComponent('channel-bridge', () => createBridge(options)),
    Promise.all(Object.entries(factories).map(async ([id, create]) => [id, await loadOptionalComponent(id, create)])),
  ]);
  const components = registrations.map(([, component]) => component).filter(Boolean);
  const toolsService = createToolsService({
    DATA,
    components,
    defaultDirectories: [
      '/home/ha/workspace/video-studio',
      '/home/ha/workspace/assets-downloader',
      '/home/ha/workspace/demo-recorder',
    ],
    labels: {
      'video-studio': '视频制作',
      'assets-downloader': '素材下载',
      'demo-recorder': '录屏演示',
    },
    descriptions: {
      'video-studio': '视频制作、分镜、渲染、质检、旧工程迁移与工作区选择',
      'assets-downloader': '下载素材',
      'demo-recorder': '录屏做演示',
    },
  });
  return {
    ...createAgentEnvironment(components.filter(component => component.extendEnvironment)),
    availability: Object.fromEntries([
      ['channel-bridge', !!bridge],
      ...registrations.map(([id, component]) => [id, !!component]),
    ]),
    componentRoutes: [bridge?.route, ...components.map(component => component.route)].filter(Boolean),
    toolsService,
    mountedPathResolver({ selectedTools, contexts }) {
      const channelId = contexts['channel-bridge']?.channelId;
      return (source, location) => findEpisodePath(source, {
        selectedTools, channelId, listTools: toolsService.listForPrompt,
      }, location);
    },
    toolSettings: new Map(components.filter(component => component.settings).map(component => [
      component.settings.key, component.settings,
    ])),
    toolCatalogFields: { channelBridge: () => bridge?.describe() ?? null },
    mountContexts: new Map(bridge ? [['channel-bridge', bridge.mount]] : []),
  };
}
