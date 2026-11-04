import { actionResult } from '../result.mjs';

export function createReleaseActions({ instances, runtimeResources }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
    if (command === 'release') { const data = input; if (instances.has(data.id)) { runtimeResources.release(data.id); } return actionResult( 200, { ok: true }); }
  };
}
