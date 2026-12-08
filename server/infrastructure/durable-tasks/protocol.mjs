export const VERSION = 1;
export const OUTPUT_LIMIT = 64 * 1024;
export const HEARTBEAT_MS = 1500;
export const STALE_MS = 12000;
export const terminal = state => ['completed', 'failed', 'stopped', 'interrupted'].includes(state);
