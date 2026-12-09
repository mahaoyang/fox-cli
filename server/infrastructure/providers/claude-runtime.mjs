import path from 'node:path';
import { installedBinary } from '../processes/installed-binary.mjs';

export function resolveClaude(runtimes) {
  const managed = runtimes.status().find(runtime => runtime.name === 'claude')?.current;
  return runtimes.resolve('claude', managed ? undefined : installedBinary('claude'));
}

// Keep the inherited provider and credentials from overriding this account.
const claudeOverrides = /^(?:ANTHROPIC_|CLAUDE_CODE_|CLAUDE_CONFIG_DIR$|CLAUDECODE$)/i;
// Long command output stays in context for the rest of the session; keep less of it.
const outputLimit = base => ({ BASH_MAX_OUTPUT_LENGTH: base.BASH_MAX_OUTPUT_LENGTH || '10000' });

export function claudeEnv(home, base) {
  const env = Object.fromEntries(Object.entries(base).filter(([key]) =>
    !claudeOverrides.test(key) || key.toUpperCase() === 'CLAUDE_CODE_GIT_BASH_PATH'));
  return {
    ...env, ...outputLimit(base), HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
}

export function claudeSystemEnv(base = process.env) {
  const env = Object.fromEntries(Object.entries(base).filter(([key]) => key.toUpperCase() !== 'CLAUDECODE'));
  return {
    ...env, ...outputLimit(base),
    DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
}

export function claudeTerminalUnset() {
  return [...new Set([
    'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS',
    'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR',
    'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY',
    ...Object.keys(process.env).filter(key => claudeOverrides.test(key) &&
      key.toUpperCase() !== 'CLAUDE_CODE_GIT_BASH_PATH' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)),
  ])];
}
