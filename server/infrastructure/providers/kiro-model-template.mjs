import { extensions } from '../../../shared/policies/providers.js';

// Bootstrap once. An empty registry is acceptable; session configuration updates
// will supply capabilities later. Never poll the CLI for display-only metadata.
export async function discoverKiroModelTemplate({ init, call, isCurrent }) {
  if (!extensions(init).includes('_kiro/config/template') || !isCurrent()) return null;
  await call('authenticate', { methodId: init.authMethods?.[0]?.id || 'aws-builder-id' });
  if (!isCurrent()) return null;
  return call('_kiro/config/template', {});
}
