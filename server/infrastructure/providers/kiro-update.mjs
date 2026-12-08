import { normalizeKiroPacket } from '../../../shared/policies/context-usage/adapters/kiro.js';

export function createKiroUpdateNormalizer(conversations) {
  return (id, params) => {
    if (!params?.update?._meta?.kiro) return params;
    const entry = conversations.get(id)?.get(params.sessionId);
    const model = entry?.session?.configOptions?.find(option => option.id === 'model')?.currentValue;
    return normalizeKiroPacket(params, model);
  };
}
