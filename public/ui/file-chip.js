// Icon, kind and name shared by attachment chips and file links in replies.
export function fileKind(name) {
  const ext = name.replace(/ \(\d+\)(?=\.[^.]+$|$)/, '').split('.').pop().toLowerCase();
  if (/^(png|jpe?g|gif|webp|bmp|avif|svg|ico)$/.test(ext)) return 'image';
  if (/^(js|mjs|cjs|ts|tsx|jsx|py|rs|go|java|c|cpp|h|css|html|sh|sql|vue|svelte)$/.test(ext)) return 'code';
  if (/^(json|ya?ml|toml|xml|ini|csv)$/.test(ext)) return 'data';
  if (/^(md|txt|log|rst|pdf|docx?|rtf)$/.test(ext)) return 'text';
  if (/^(zip|gz|tar|7z|rar)$/.test(ext)) return 'archive';
  if (/^(mp3|wav|ogg|flac|m4a)$/.test(ext)) return 'audio';
  if (/^(mp4|mov|webm|mkv)$/.test(ext)) return 'video';
  return 'file';
}
export const fileIcons = {
  folder:'M3 7V5h6l2 2h10v13H3z',
  file:'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6',
  image:'M4 3h16v18H4z M4 16l5-5 4 4 3-3 4 4 M8 7h.01',
  code:'M8 7l-5 5 5 5 M16 7l5 5-5 5 M14 4l-4 16',
  instruction:'M4 4h16v16H4z M8 8h8 M8 12h8 M8 16h5',
  data:'M8 3H5v7l-2 2 2 2v7h3 M16 3h3v7l2 2-2 2v7h-3 M10 9h4 M10 15h4',
  text:'M14 2H5v20h14V7z M14 2v6h5 M8 12h8 M8 16h6',
  archive:'M4 3h16v18H4z M10 3v3h4v3h-4v3h4v5h-4v-5',
  audio:'M9 18V5l12-2v13 M9 8l12-2 M9 18a3 3 0 1 1-3-3h3 M21 16a3 3 0 1 1-3-3h3',
  video:'M3 5h13v14H3z M16 10l5-3v10l-5-3'
};
export const baseName = path => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
// A long name is cut in the middle so its ending and extension stay readable.
export function chipName(label, escape) {
  const tail = label.length > 24 ? label.slice(-10) : '';
  return `<span class="prompt-file-name"><span class="prompt-file-stem">${escape(tail ? label.slice(0, -10) : label)}</span><span class="prompt-file-suffix">${escape(tail)}</span></span>`;
}
