// v1.0.7 stored Channel Bridge state directly on the mounts record.
export function readLegacyMountContexts(mounts) {
  return {
    contexts: Object.hasOwn(mounts, 'channel') ? { 'channel-bridge': mounts.channel } : {},
    injectedContexts: typeof mounts.injectedChannelSig === 'string'
      ? { 'channel-bridge': mounts.injectedChannelSig }
      : {},
  };
}
