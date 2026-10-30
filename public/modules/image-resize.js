import { attachmentAdapter } from '../../shared/policies/attachment-adapters/index.js';

// Resize only still PNG/JPEG inline inputs. Never rewrite originals, animations,
// or path references. PNG stays lossless to preserve screenshot text/transparency.
export async function resizeInlineImage(file, provider, enabled = true) {
  if (!enabled || !/\.(png|jpe?g)$/i.test(file.name)) return file;
  const policy = attachmentAdapter(provider);
  let bitmap;
  try {
    // acTL precedes APNG frame data; do not flatten animated PNGs.
    if (/\.png$/i.test(file.name)) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const view = new DataView(bytes.buffer);
      for (let offset = 8; offset + 12 <= bytes.length;) {
        const length = view.getUint32(offset);
        if (String.fromCharCode(...bytes.subarray(offset + 4, offset + 8)) === 'acTL') return file;
        if (length > bytes.length - offset - 12) break;
        offset += length + 12;
      }
    }
    bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    if (!width || !height || width * height > policy.resizeDecodePixels) return file;
    const scale = Math.min(1, policy.resizeMaxEdge / Math.max(width, height), Math.sqrt(policy.resizeMaxPixels / (width * height)));
    if (scale >= 1) return file;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const mime = /\.png$/i.test(file.name) ? 'image/png' : 'image/jpeg';
    const blob = await new Promise(resolve => canvas.toBlob(resolve, mime, 0.9));
    if (!blob || blob.size > policy.inlineImageBytes || blob.size >= file.size) return file;
    return new File([blob], file.name, { type: mime, lastModified: file.lastModified });
  } catch { return file; }
  finally { bitmap?.close(); }
}
