export function createProviderUsageProtocol({ operation, rpc, queryAntigravityUsage }) {
  return async (id, item) => {
    if (item.provider === 'antigravity') return { success: true, data: await queryAntigravityUsage(item) };
    const method = operation(id, 'usage');
    return method ? (await rpc(id, method, {}, 20000)) ?? { success: false } : undefined;
  };
}
