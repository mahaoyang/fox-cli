// Kiro @file: 250 KB; images: under 10 MB, up to 10 per request.
// https://kiro.dev/docs/cli/chat/file-references/
// https://kiro.dev/docs/cli/chat/images/
import common from './common.js';
export default Object.freeze({
  ...common,
  id: 'kiro', inlineTextBytes: 250000, inlineImageBytes: 10 * 1024 * 1024 - 1,
  maxImages: 10, preferLocalImagePath: true,
  textLimitBasis: 'Kiro 文档 @文件上限（250 KB，保守按十进制）',
  imageLimitBasis: 'Kiro 文档：小于 10 MB，单次交互最多 10 张（不累计整个会话）',
});
