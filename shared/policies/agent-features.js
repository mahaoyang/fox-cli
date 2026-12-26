import { expertToolVersion } from '../contracts/expert.js';
import { optionChoices } from './config-options.js';
import { ccrClientFamily, extensions } from './providers.js';

const methods = {
  compact: ['session/compact', '_kiro/session/compact'],
  context: ['session/context', '_kiro/session/context'],
  usage: ['account/usage', '_kiro/account/getUsage'],
  steer: ['_session/steer'],
};

const checkedClients = new Set(['claude', 'codex']);
const nativeCompactionClients = new Set(['claude', 'codex', 'antigravity']);
const modelOption = session => session?.configOptions?.find(option => option.id === 'model');
function selectedModelCapability(session) {
  const model = modelOption(session);
  return optionChoices(model).find(option => option.value === model.currentValue)?._meta?.fox;
}
function relayClient(session) {
  if (checkedClients.has(session?.executionClient)) return session.executionClient;
  const advertised = selectedModelCapability(session)?.executionClient;
  if (checkedClients.has(advertised)) return advertised;
  const model = modelOption(session)?.currentValue;
  return model ? ccrClientFamily(model) : 'ccr';
}

export function agentAccountCapabilities(provider) {
  return {
    usageSource: provider === 'antigravity' ? 'local-command' : provider === 'ccr' ? 'gateway' : 'agent',
    briefContext: provider === 'ccr',
  };
}

export function currentAgentSession(profile) {
  return profile?.conversations?.find(entry => entry.sessionId === profile.sessionId)?.session;
}

// Execution rules follow the client that owns the native session. A model name
// only participated in CCR routing before the selected client was persisted.
export function agentExecution(provider = 'kiro', session) {
  const client = provider === 'ccr' ? relayClient(session) : provider;
  return {
    client,
    attachmentProvider: client,
    awaitCancellation: client === 'codex',
    nativeExpertTool: client === 'codex' && session?.foxExpertTool === expertToolVersion,
    steerInput: client === 'codex' || client === 'claude' ? 'blocks' : 'text',
    nativeCompaction: nativeCompactionClients.has(client),
    backgroundLaunch: client === 'claude' ? undefined // Claude Code runs its own background tasks.
      : client === 'deepseek' || session?.foxBackgroundTool === true ? 'provider-tool' : 'inline',
  };
}

export function resolveAgentCapabilities(init, provider, session) {
  const execution = agentExecution(provider, session);
  const advertised = extensions(init);
  const capabilities = init?.agentCapabilities;
  const modelCapability = selectedModelCapability(session)?.promptCapabilities;
  const prompt = { ...capabilities?.promptCapabilities, provider: execution.attachmentProvider };
  // Model metadata can narrow what the connected client advertised. The client
  // still has to support the representation even when the model accepts it.
  for (const key of ['image', 'audio', 'embeddedContext']) {
    prompt[key] = prompt[key] === true && modelCapability?.[key] !== false;
  }
  const operations = {};
  for (const [feature, [standard, legacy]] of Object.entries(methods)) {
    if (provider === 'ccr' && feature === 'steer' && !checkedClients.has(execution.client)) continue;
    operations[feature] = execution.client === 'kiro' && legacy && advertised.includes(legacy)
      ? legacy : [standard, legacy].find(method => method && advertised.includes(method));
  }
  // Fox's steer extension carries foxMainBot through to the transcript. A
  // legacy user-only extension does not promise to preserve the sender.
  const fox = capabilities?._meta?.fox;
  const foxSteer = Array.isArray(fox?.extensionMethods) && fox.extensionMethods.includes(operations.steer);
  const expertSteer = !!operations.steer && (fox?.expertSteer ?? foxSteer) === true;
  return {
    ...execution, account: agentAccountCapabilities(provider), prompt, operations, expertSteer,
    sessions: { ...capabilities?.sessionCapabilities, load: capabilities?.loadSession === true },
  };
}

export function agentFeatureMethod(init, feature, provider, session) {
  const operations = resolveAgentCapabilities(init, provider, session).operations;
  return Object.hasOwn(operations, feature) ? operations[feature] : undefined;
}

export function agentContextParams(method, sessionId) {
  return method === '_kiro/session/context' ? { sessionId, subcommand: 'show' } : { sessionId };
}

export function agentSessionCapability(init, feature) {
  return Boolean(resolveAgentCapabilities(init).sessions[feature]);
}
