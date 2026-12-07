import fs from 'node:fs';
import path from 'node:path';

export const BUILTIN_LOCAL_ENV_ID = 'builtin:local-env';

export function getBuiltinLocalEnvTool({ ROOT }) {
  const skillDir = path.join(ROOT, 'vendor', 'local-env');
  const skillPath = path.join(skillDir, 'SKILL.md');
  return {
    id: BUILTIN_LOCAL_ENV_ID,
    name: 'local-env',
    displayName: '本机环境',
    path: skillDir,
    exists: fs.existsSync(skillPath),
    builtin: true,
    hasSkill: fs.existsSync(skillPath),
    skillPath,
    description: '本机公共工具链（ffmpeg、CUDA、uv）与模型目录统一管理规范（WSL/Linux & Windows）',
  };
}
