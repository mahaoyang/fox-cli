import { agentAccountCapabilities } from '../../../shared/policies/agent-features.js';

export function createProviderUsageProtocol({ operation, rpc, queryAntigravityUsage }) {
  return async (id, item) => {
    if (agentAccountCapabilities(item.provider).usageSource === 'local-command') return { success: true, data: await queryAntigravityUsage(item) };
    const method = operation(id, 'usage');
    return method ? (await rpc(id, method, {}, 20000)) ?? { success: false } : undefined;
  };
}
