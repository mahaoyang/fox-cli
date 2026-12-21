export function mcpAccountConfig(config, id) {
  const account = config.accounts.find(item => item.id === id);
  if (!account?.oauth?.refresh_token && !account?.oauth?.access_token) {
    throw new Error('账户授权已变更，请重新授权后导出');
  }
  const { label, oauth, proxy, enabled, expires_at } = account;
  return {
    mode: 'mcp',
    mcp_url: config.mcp_url,
    mcp_client_id: config.mcp_client_id || '',
    accounts: [{ id, label, oauth, proxy, enabled, expires_at }],
  };
}

export function readCloudBundle(text) {
  const data = JSON.parse(text);
  if (data?.format !== 'fox-cloud-v1' || !data.providers || Array.isArray(data.providers)
      || typeof data.providers !== 'object' || !Object.keys(data.providers).length
      || Object.values(data.providers).some(value => !value || typeof value !== 'object' || Array.isArray(value))) {
    throw new Error('请选择 Fox CLI 云配置包，单项文件请在对应厂商下导入');
  }
  return data.providers;
}
