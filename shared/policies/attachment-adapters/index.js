import kiro from './kiro.js';
import codex from './codex.js';
import common from './common.js';
export const PATH_FALLBACK_UPLOAD_BYTES = common.pathFallbackUploadBytes;
const binary = /\.(mp4|mov|webm|mkv|avi|m4v|mpeg|mpg|mp3|wav|ogg|flac|m4a|pdf|docx?|xlsx?|pptx?|zip|gz|tar|7z|rar|exe|dll|bin)$/i;
const imageFile = name => /\.(png|jpe?g|webp|gif)$/i.test(name);
export function attachmentAdapter(provider) { return provider === 'kiro' ? kiro : provider === 'codex' ? codex : common; }
// Local references always stay paths. Provider budgets apply to library content.
export function attachmentMode(provider, { name, size, native = false, imageSupported = true }) {
  if (native) return 'path';
  const policy = attachmentAdapter(provider);
  if (imageFile(name)) return size > policy.inlineImageBytes || !imageSupported ? 'path' : 'image';
  return binary.test(name) || size > policy.inlineTextBytes ? 'path' : 'text';
}
