import path from 'node:path';
import { createAgentEnvironment, realUserHome } from '../infrastructure/processes/agent-env.mjs';
import { createToolsService } from '../infrastructure/tools/index.mjs';
import { loadOptionalComponent } from './optional-component.mjs';

export async function createComponentAgentEnvironment() {
  const [local, compshare, xiangongyun, fishAudio, elevenLabs] = await Promise.all([
    loadOptionalComponent('local-env', () => import('../infrastructure/components/local-env.mjs')),
    loadOptionalComponent('compshare', () => import('../infrastructure/components/compshare-cli.mjs')),
    loadOptionalComponent('xiangongyun', () => import('../infrastructure/components/xiangongyun.mjs')),
    loadOptionalComponent('fish-audio', () => import('../infrastructure/components/fish-audio.mjs')),
    loadOptionalComponent('elevenlabs', () => import('../infrastructure/components/elevenlabs/index.mjs')),
  ]);
  const extenders = [
    local?.sharedToolchainEnv,
    compshare?.compshareAgentEnv,
    xiangongyun?.xiangongyunAgentEnv,
    fishAudio?.fishAudioAgentEnv,
    elevenLabs?.elevenlabsAgentEnv,
  ].filter(Boolean);
  const extend = (base, context) => Object.assign({}, ...extenders.map(fn => fn(base, context)));
  return { ...createAgentEnvironment(extend), local };
}

export async function registerComponents({ ROOT, DATA, runtimes, local }) {
  const [compshare, xiangongyun, fishAudio, elevenLabs, featurize, media, bridge, radar, imageCli, searchConsole] = await Promise.all([
    loadOptionalComponent('compshare', async () => (await import('../infrastructure/components/compshare-cli.mjs')).createCompshareComponent({ ROOT, DATA })),
    loadOptionalComponent('xiangongyun', async () => (await import('../infrastructure/components/xiangongyun.mjs')).createXiangongyunComponent({ ROOT, DATA })),
    loadOptionalComponent('fish-audio', async () => (await import('../infrastructure/components/fish-audio.mjs')).createFishAudioComponent({ ROOT, DATA })),
    loadOptionalComponent('elevenlabs', async () => (await import('../infrastructure/components/elevenlabs/index.mjs')).createElevenLabsComponent({ ROOT, DATA, runtimes })),
    loadOptionalComponent('featurize', async () => (await import('../infrastructure/components/featurize.mjs')).createFeaturizeComponent({ ROOT })),
    loadOptionalComponent('media-postprocess', async () => (await import('../infrastructure/components/media-postprocess.mjs')).createMediaPostprocessComponent({ ROOT, DATA })),
    loadOptionalComponent('channel-bridge', async () => {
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
        mount: tools.createChannelMountAdapter(DATA, documentState),
      };
    }),
    loadOptionalComponent('github-radar', async () => {
      const { createGithubRadarComponent } = await import('../infrastructure/components/github-radar.mjs');
      const directory = path.join(realUserHome(), 'workspace', 'github-radar');
      return createGithubRadarComponent({ DATA, directory });
    }),
    loadOptionalComponent('image-cli', async () => (await import('../infrastructure/components/image-cli.mjs')).createImageCliComponent({ ROOT })),
    loadOptionalComponent('search-console', async () => (await import('../infrastructure/components/search-console/index.mjs')).createSearchConsoleComponent({ ROOT, DATA })),
  ]);
  const components = [local?.createLocalEnvComponent({ ROOT }), imageCli, compshare, xiangongyun, fishAudio, elevenLabs, featurize, media, radar, searchConsole].filter(Boolean);
  return {
    availability: {
      'channel-bridge': !!bridge, compshare: !!compshare, xiangongyun: !!xiangongyun,
      'fish-audio': !!fishAudio, elevenlabs: !!elevenLabs, featurize: !!featurize, 'github-radar': !!radar,
      'local-env': !!local, 'image-cli': !!imageCli, 'media-postprocess': !!media, 'search-console': !!searchConsole,
    },
    componentRoutes: [bridge?.route, fishAudio?.route, elevenLabs?.route, searchConsole?.route].filter(Boolean),
    toolsService: createToolsService({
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
    }),
    toolSettings: new Map(components.filter(component => component.settings).map(component => [
      component.settings.key, component.settings,
    ])),
    toolCatalogFields: { channelBridge: () => bridge?.describe() ?? null },
    mountContexts: new Map(bridge ? [['channel-bridge', bridge.mount]] : []),
  };
}
