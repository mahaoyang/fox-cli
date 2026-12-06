import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export function createCodexLoginStorage({ ensureProfile, instanceHome }) {
  return function stageCodexLogin() {
    const id = 'login-' + randomUUID();
    const env = ensureProfile(id);
    const source = path.join(env.CODEX_HOME, 'auth.json');
    return {
      id,
      env,
      validate() {
        if (!fs.existsSync(source)) throw new Error('Codex 未写入登录凭据，保留旧登录');
        JSON.parse(fs.readFileSync(source, 'utf8'));
      },
      commit(profileId) {
        const target = path.join(ensureProfile(profileId).CODEX_HOME, 'auth.json');
        const temporary = target + '.new';
        try {
          fs.copyFileSync(source, temporary);
          fs.chmodSync(temporary, 0o600);
          fs.renameSync(temporary, target);
        } finally {
          fs.rmSync(temporary, { force: true });
        }
      },
      cleanup() {
        fs.rmSync(instanceHome(id), { recursive: true, force: true });
      },
    };
  };
}
