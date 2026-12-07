import { extensions } from './providers.js';

const methods = {
  compact: ['session/compact', '_kiro/session/compact'],
  context: ['session/context', '_kiro/session/context'],
  usage: ['account/usage', '_kiro/account/getUsage'],
  steer: ['_session/steer'],
};

// Prefer the provider's existing wire format when both variants are advertised.
export function agentFeatureMethod(init, feature, provider) {
  const advertised = extensions(init);
  const [standard, legacy] = Object.hasOwn(methods, feature) ? methods[feature] : [];
  if ((!provider || provider === 'kiro') && legacy && advertised.includes(legacy)) return legacy;
  return [standard, legacy].find(method => method && advertised.includes(method));
}

export function agentContextParams(method, sessionId) {
  return method === '_kiro/session/context' ? { sessionId, subcommand: 'show' } : { sessionId };
}

export function agentSessionCapability(init, feature) {
  const capabilities = init?.agentCapabilities;
  return !!(feature === 'load' ? capabilities?.loadSession : capabilities?.sessionCapabilities?.[feature]);
}
