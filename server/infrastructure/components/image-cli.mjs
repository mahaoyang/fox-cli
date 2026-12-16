import { existsSync } from 'node:fs';
import path from 'node:path';

export function createImageCliComponent({ ROOT }) {
  const id = 'builtin:image-cli';
  const directory = path.join(ROOT, 'vendor', 'image-cli');
  const skillPath = path.join(directory, 'SKILL.md');
  return {
    id, defaultEnabled: true,
    describe() {
      const exists = existsSync(skillPath);
      return {
        id, name: 'image-cli', displayName: 'CLI 生图', builtin: true,
        path: directory, skillPath, hasSkill: exists, exists,
        description: '优先 agy（Antigravity CLI）生图，失败换 Codex',
      };
    },
  };
}
