import fs from 'node:fs/promises';

export function readPublicAsset(pathname) {
  const relative = pathname === '/theme-policy.js' ? '../../shared/theme-policy.cjs'
    : pathname.startsWith('/shared/policies/') ? '../..' + pathname : '../../public' + pathname;
  return fs.readFile(new URL(relative, import.meta.url));
}
