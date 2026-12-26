import { sessionComponentPreferences } from '../../shared/policies/session-components.js';
import { componentEnabled, loadOptionalComponent } from './optional-component.mjs';

export async function registerSessionComponents(options) {
  const preferences = () => sessionComponentPreferences(options.preferences());
  const liveEnabled = () => preferences()['fox-live'];
  const [live, prices, usage] = await Promise.all([
    loadOptionalComponent('fox-live', async () => {
      const [{ createLiveService }, { createLiveDelivery }, { createLiveStore, liveRequestDigest }, { readLiveObservation }, { createLiveRoutes }] = await Promise.all([
        import('../application/live/service.mjs'),
        import('../application/live/delivery.mjs'),
        import('../infrastructure/persistence/live.mjs'),
        import('../infrastructure/files/live-observation.mjs'),
        import('../transport/live.mjs'),
      ]);
      const execute = createLiveService({
        ...options, liveEnabled, createLiveStore, liveRequestDigest, readLiveObservation, deliver: createLiveDelivery(options),
      });
      const route = createLiveRoutes({ execute });
      return {
        route: request => liveEnabled() ? route(request) : undefined,
        remove: execute.remove, dispose: execute.dispose,
      };
    }),
    loadOptionalComponent('model-pricing', async () => {
      const [{ createCodexPriceCache }, { sendJson }] = await Promise.all([
        import('../infrastructure/providers/codex-pricing.mjs'), import('../transport/http.mjs'),
      ]);
      const read = createCodexPriceCache(options.DATA);
      return async ({ req, res, url }) => {
        if (req.method === 'GET' && url.pathname === '/api/codex-prices') {
          sendJson(res, 200, await read(url.searchParams.getAll('model')));
        }
      };
    }),
    loadOptionalComponent('account-usage', async () => {
      const [{ createAccountUsageQuery }, { createAccountUsageRoutes }, { createProviderUsageProtocol }] = await Promise.all([
        import('../application/profiles/account-usage.mjs'), import('../transport/account-usage.mjs'),
        import('../infrastructure/providers/usage-protocol.mjs'),
      ]);
      const execute = createAccountUsageQuery({ readUsage: createProviderUsageProtocol(options) });
      return { execute, route: createAccountUsageRoutes({ execute }) };
    }),
  ]);
  return {
    availability() {
      const settings = preferences();
      const storybook = componentEnabled('session-panels') && componentEnabled('storybook') && settings.storybook;
      const flow = componentEnabled('session-panels') && componentEnabled('flow') && settings.flow;
      return {
        'session-panels': storybook || flow,
        storybook, flow, 'fox-live': !!live && settings['fox-live'],
        'model-pricing': !!prices, 'account-usage': !!usage,
      };
    },
    routes: prices ? [prices] : [],
    readUsage: usage?.execute,
    profileRoutes: [live?.route, usage?.route].filter(Boolean),
    onRemoved: live?.remove,
    dispose: live?.dispose,
  };
}
