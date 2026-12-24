import path from 'node:path';
import {
  checkHy2ProxyConfig,
  createSingboxProxyPool,
  resolveSingboxBinary,
} from '../../../../vendor/elevenlabs/core.mjs';
import {
  elevenlabsAgentEnv,
  getElevenLabsConfig,
  exportElevenLabsConfig,
  saveElevenLabsConfig,
  importElevenLabsConfig,
  clearElevenLabsConfig,
} from './accounts.mjs';
import { describeBundledTool, publishBundledFiles } from '../shared/bundled-skill.mjs';
import { createElevenLabsRoutes } from './routes.mjs';

export { elevenlabsAgentEnv };

const BUILTIN_ELEVENLABS_ID = 'builtin:elevenlabs';

export function createElevenLabsComponent({ ROOT = '', DATA, runtimes = null } = {}) {
  publishBundledFiles({ ROOT, DATA, name: 'elevenlabs', files: ['SKILL.md', 'core.mjs', 'elevenlabs_cli.mjs'] });
  const proxyTempDir = DATA ? path.join(DATA, 'elevenlabs', 'proxies') : '';
  const resolveBinary = async () => {
    if (runtimes?.resolve) {
      try {
        const resolved = await runtimes.resolve('sing-box');
        if (resolved) return resolved;
      } catch { /* fallback to PATH / managed versions.json */ }
    }
    return resolveSingboxBinary();
  };
  const proxyPool = createSingboxProxyPool({ tempDir: proxyTempDir, resolveBinary });
  process.once('exit', () => proxyPool.closeAll());
  const checkProxy = async (outbound) => {
    const bin = await resolveBinary();
    return checkHy2ProxyConfig(outbound, { singboxPath: bin, tempDir: proxyTempDir });
  };
  return {
    extendEnvironment: elevenlabsAgentEnv,
    id: BUILTIN_ELEVENLABS_ID,
    route: createElevenLabsRoutes({ proxyPool, checkProxy, tempDir: proxyTempDir }),
    describe: () => describeBundledTool({
      ROOT, DATA, id: BUILTIN_ELEVENLABS_ID, name: 'elevenlabs', displayName: 'ElevenLabs',
      description: 'ElevenLabs 多账户 MCP与 API 双模式语音合成、音效与创意工具，支持自动自省额度/过期并优先消耗过期最早的账户',
    }),
    settings: {
      key: 'elevenlabs-config',
      read: getElevenLabsConfig,
      save: (payload, options) => saveElevenLabsConfig(payload, { ...(options || {}), proxyPool, checkProxy, tempDir: proxyTempDir }),
      import: importElevenLabsConfig,
      export: exportElevenLabsConfig,
      clear: (options) => clearElevenLabsConfig({ ...(options || {}), proxyPool }),
    },
  };
}
