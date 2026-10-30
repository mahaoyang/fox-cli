import { setTimeout as delay } from 'node:timers/promises';
import { extensions } from '../../../shared/policies/providers.js';
import { optionChoices } from '../../../shared/policies/config-options.js';

// Kiro initializes an empty model registry. authenticate starts its asynchronous
// refresh; config/template itself only reads the registry and never refreshes it.
export async function discoverKiroModelTemplate({ init, call, isCurrent, wait = delay, timeout = 20000 }) {
  if (!extensions(init).includes('_kiro/config/template')) return null;
  await call('authenticate', { methodId: init.authMethods?.[0]?.id || 'aws-builder-id' });
  const deadline = Date.now() + timeout;
  do {
    if (!isCurrent()) return null;
    const template = await call('_kiro/config/template', {});
    if (optionChoices(template?.configOptions?.find(o => o.id === 'model')).length) return template;
    if (Date.now() >= deadline) throw new Error('Kiro 模型能力目录加载超时');
    await wait(250);
  } while (true);
}
