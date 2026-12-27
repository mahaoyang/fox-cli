import { statSync } from 'node:fs';
import path from 'node:path';

export function createImageCliComponent({ ROOT }) {
  const id = 'builtin:image-cli';
  const directory = path.join(ROOT, 'vendor', 'image-cli');
  const skillPath = path.join(directory, 'SKILL.md');
  const files = [skillPath, ...['image_cli.mjs', 'output.mjs'].map(name => path.join(directory, name))];
  return {
    id, defaultEnabled: true,
    describe() {
      const stats = files.map(file => statSync(file, { throwIfNoEntry: false }));
      const exists = stats.every(stat => stat?.isFile());
      return {
        id, name: 'image-cli', displayName: 'CLI 生图', builtin: true,
        path: directory, skillPath, hasSkill: Boolean(stats[0]?.isFile()), exists,
        // Keep skill discovery separate from contractPath, which enables managed background launches.
        contractRevision: exists ? stats.map(stat => `${stat.mtimeMs}:${stat.size}`).join('|') : '',
        description: '用 image_cli.mjs --out，出图即停，已关标准输入',
      };
    },
  };
}
