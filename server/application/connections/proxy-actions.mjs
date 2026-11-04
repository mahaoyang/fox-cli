import { actionResult } from '../result.mjs';
import { waitForPort } from '../../infrastructure/network/proxy.mjs';
import { proxyNodes, exitInfo } from '../../infrastructure/network/proxy-tools.mjs';

export function createProxyActions({ proxyDiagnostics, proxyProcesses, diagnostics, startProxy }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
      if (command === 'proxy-diagnostics') return actionResult( 200, proxyDiagnostics(id));
      if (command === 'proxy-import') { const data = input; return actionResult( 200, { nodes: proxyNodes(String(data.content || '')) }); }

      if (command === 'proxy-exit') {
        let proxy;
        if (proxyProcesses.has(id) && proxyProcesses.get(id).proxyUri !== item.proxyUri) throw new Error('代理已更改，请重连后检测');
        if (item.proxyUri) { if (item.proxyEnabled === false) throw new Error('代理已暂停，此配置禁止直连'); proxy = await startProxy(item); await waitForPort(Number(new URL(proxy).port)); }
        return actionResult( 200, await exitInfo(proxy));
      }

  };
}
