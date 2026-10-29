import kiro from './kiro.js';
import codex from './codex.js';
import common from './common.js';
export const PATH_FALLBACK_UPLOAD_BYTES = common.pathFallbackUploadBytes;
const binary = /\.(mp4|mov|webm|mkv|avi|m4v|mpeg|mpg|mp3|wav|ogg|flac|m4a|pdf|docx?|xlsx?|pptx?|zip|gz|tar|7z|rar|exe|dll|bin)$/i;
const imageFile = name => /\.(png|jpe?g|webp|gif)$/i.test(name);
export function attachmentAdapter(provider) { return provider === 'kiro' ? kiro : provider === 'codex' ? codex : common; }
// Shared by the composer and backend so the same provider policy applies before
// FileReader/copying and again when expanding persisted attachments for sending.
export function attachmentMode(provider, { name, size, native = false, imageSupported = true }) {
  const policy = attachmentAdapter(provider);
  if (imageFile(name)) return size > policy.inlineImageBytes || !imageSupported || (native && policy.preferLocalImagePath) ? 'path' : 'image';
  const knownText=/\.(txt|md|markdown|log|rst|js|mjs|cjs|ts|tsx|jsx|py|rs|go|java|c|cpp|h|css|html|sh|sql|vue|svelte|json|yaml|yml|toml|xml|ini|csv)$/i.test(name);
  return (native && !knownText) || binary.test(name) || size > policy.inlineTextBytes ? 'path' : 'text';
}
