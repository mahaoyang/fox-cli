import common from './common.js';
// Audited upstream snapshot; this is a sanity guard, not a target upload size.
// https://github.com/openai/codex/blob/23934d31b15b1127c83535f84854e5009f7cd51d/codex-rs/utils/image/src/lib.rs
const sourceImageInputBytes = 1024 * 1024 * 1024;
export default Object.freeze({
  ...common,
  id: 'codex',
  resizeMaxEdge: 2048,
  resizeMaxPixels: 2048 * 2048,
  sourceRevision: '23934d31b15b1127c83535f84854e5009f7cd51d',
  sourceImageInputBytes,
  inlineImageBytes: Math.min(common.inlineImageBytes, sourceImageInputBytes),
  imageLimitBasis: 'Fox 通用预算与 Codex 源码安全上限取较小值；运行时能力另行检查',
});
