import { agentFeatureMethod } from '../../../shared/policies/agent-features.js';
import { checkpointReader } from './antigravity-checkpoint.mjs';
import { antigravityActivity } from './antigravity-activity.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { installedBinary } from '../processes/installed-binary.mjs';
import { contextPacket } from '../../../shared/policies/context-usage/common.js';
import { requestUsage } from '../../../shared/policies/context-usage/request-usage.js';

function antigravityBinary() {
  const binary = installedBinary('agy');
  if (binary) return binary;
  throw new Error('找不到 agy，请安装 Google Antigravity CLI 并将其加入 PATH');
}

export function resolveAntigravity(runtimes) {
  return runtimes ? runtimes.resolve('agy', installedBinary('agy')) : Promise.resolve(antigravityBinary());
}

export function antigravityEnv(home, env) {
  return { ...env, HOME: home, USERPROFILE: home };
}

const runFile = promisify(execFile);
const workerFlags = new Map();

// Multiple windows may have different adapters for the same AGY transcript.
const pendingCompactions = new Map();
function compactSession(call, home, sessionId) {
  const key = JSON.stringify([home, sessionId]);
  if (home && pendingCompactions.has(key)) return pendingCompactions.get(key);
  const run = async () => {
    const confirmed = await checkpointReader(home, sessionId);
    const result = await call('session/prompt', { sessionId: sessionId, prompt: [{ type: 'text', text: '/compact' }] });
    if (result?.stopReason === 'cancelled') return { stopReason: 'cancelled' };
    if (result?.compacted === true) return { compacted: true };
    if (result?.stopReason === 'end_turn' && result.compacted !== false) {
      if (await confirmed?.()) return { compacted: true };
      return { confirmationMissing: 'Antigravity未报告结果' };
    }
    return { compacted: false, error: 'Antigravity 未正常结束压缩命令' };
  };
  if (!home) return run();
  const pending = run().finally(() => pendingCompactions.delete(key));
  pendingCompactions.set(key, pending);
  return pending;
}

class MissingModelError extends Error {}
const hasModel = options => options?.some(option => option.id === 'model' && option.currentValue);

const nativeCompact = init => agentFeatureMethod(init, 'compact', 'antigravity');

// Advertise the /compact fallback to Fox without overwriting the CLI's handshake.
function withCompact(init) {
  if (!init || nativeCompact(init)) return init;
  const caps = init.agentCapabilities, meta = caps?._meta, fox = meta?.fox;
  const methods = Array.isArray(fox?.extensionMethods) ? fox.extensionMethods : [];
  return { ...init, agentCapabilities: { ...caps, _meta: { ...meta, fox: {
    ...fox, extensionMethods: [...methods, 'session/compact'],
  } } } };
}

export function configureAntigravitySessions(adapter, { home, init, context, emit }) {
  const call = adapter.call.bind(adapter);
  const handshake = adapter.sessionInitialization?.bind(adapter);
  const supportsCompact = sid => nativeCompact(handshake?.(sid) ?? init);
  if (handshake) adapter.sessionInitialization = sid => withCompact(handshake(sid));
  if (handshake || !nativeCompact(init)) {
    adapter.compactionActivity = sid => supportsCompact(sid) ? undefined : antigravityActivity(adapter.isolatedPid?.(sid));
  }
  // A failed model lookup can still produce a successful ACP resume with only "mode".
  adapter.validateLoad = session => {
    if (!hasModel(session?.configOptions) && !session?.models?.currentModelId) {
      throw new MissingModelError('Antigravity 未返回模型配置，已保留原会话，请稍后重连');
    }
  };
  // Older Fox versions saved mode-only responses over the last good settings.
  adapter.recoveryOptions = entry => {
    const saved = entry.session?.configOptions;
    if (hasModel(saved)) return saved;
    const last = entry.events.findLast(({ update }) =>
      update?.sessionUpdate === 'config_option_update' && hasModel(update.configOptions));
    return last?.update.configOptions ?? saved;
  };
  adapter.call = async (method, params = {}) => {
    if (method === 'session/compact' && !supportsCompact(params.sessionId)) {
      return compactSession(call, home, params.sessionId);
    }
    if (method === 'session/load' && params.skipHistory) {
      // Budget the two isolated resume attempts within the usual RPC window.
      try { return await call(method, params, 20000); }
      catch (error) {
        // The pool has retired the incomplete worker. Retry only the non-replaying
        // restore, never a prompt, a new session, or a compaction.
        if (!(error instanceof MissingModelError) && error.code !== 'resume_timeout') throw error;
        return call(method, params, 90000);
      }
    }
    const result = await call(method, params);
    if (method === 'session/prompt' && !result?.compacted) {
      const usage = result?.usage;
      const turnUsage = requestUsage({
        input: usage?.inputTokens, output: usage?.outputTokens, reasoning: usage?.thoughtTokens,
        cacheRead: usage?.cachedReadTokens, cacheWrite: usage?.cachedWriteTokens,
      });
      if (turnUsage) {
        const current = context(params.sessionId);
        emit(contextPacket(params.sessionId, { ...current, source: 'antigravity', turnUsage }));
      }
    }
    return result;
  };
  return withCompact(init);
}

export async function antigravityAcpArgs(binary, { cwd, env, mcp }) {
  if (!mcp) return ['acp'];
  let pending = workerFlags.get(binary);
  if (!pending) {
    pending = runFile(binary, ['acp', '--help'], {
      cwd, env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }, timeout: 2500, windowsHide: true,
    }).then(({ stdout, stderr }) => /(?:^|\s)--process-per-session(?:\s|$)/m.test(stdout + '\n' + stderr), () => false);
    workerFlags.set(binary, pending);
  }
  return await pending ? ['acp', '--process-per-session'] : ['acp'];
}


export async function deleteAntigravityConversation(binary, sessionId, { env }) {
  if (typeof sessionId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sessionId)) {
    throw new Error('Antigravity 原生会话 ID 无效');
  }
  const run = args => runFile(binary, ['conversations', ...args], {
    cwd: env.HOME, env, timeout: 20000, windowsHide: true, maxBuffer: 8 * 1024 * 1024,
  }).catch(error => {
    throw new Error(error.killed ? 'Antigravity 会话回收超时' : 'Antigravity 会话回收命令失败，请检查 CLI 版本和配置');
  });
  async function hasConversation() {
    const { stdout } = await run(['list', '--limit', '0']);
    if (stdout.trim() === 'No saved conversations found.') return false;
    if (!/^Saved conversations: \d+/m.test(stdout) || !/^ID\s+SIZE\s+/mi.test(stdout)) {
      throw new Error('Antigravity 会话列表格式无法识别');
    }
    return stdout.split(/\r?\n/).some(line => line.trim().split(/\s+/, 1)[0] === sessionId);
  }
  if (!await hasConversation()) return;
  await run(['clean', '--yes', sessionId]);
  if (await hasConversation()) throw new Error('Antigravity 原生会话仍出现在列表中');
}

export async function readAntigravityUsage(binary, { cwd, env }) {
  // This read-only subprocess can hang in SIGTERM teardown while an API
  // request is pending. Bound only the quota query, never the ACP session.
  const { stdout } = await runFile(binary, ['usage', '--json'], { cwd, env, timeout: 20000, killSignal: 'SIGKILL', windowsHide: true })
    .catch(error => {
      throw new Error(error.killed ? 'Antigravity 额度查询超时' : 'Antigravity 额度查询失败，请检查登录和网络');
    });
  let response;
  try { response = JSON.parse(stdout); }
  catch { throw new Error('Antigravity 返回的额度数据格式无效'); }
  const groups = response?.command?.data?.groups;
  if (response?.status !== 'SUCCESS' || !Array.isArray(groups)) {
    throw new Error('Antigravity 未返回额度，请检查登录和网络');
  }
  return {
    provider: 'antigravity',
    groups: groups.filter(group => typeof group?.name === 'string' && Array.isArray(group.buckets)).map(group => ({
      name: group.name,
      buckets: group.buckets.filter(bucket => typeof bucket?.window === 'string').map(bucket => {
        const reset = Date.parse(bucket.reset_time);
        const fraction = bucket.remaining_fraction;
        return {
          window: bucket.window,
          name: typeof bucket.name === 'string' ? bucket.name : bucket.window,
          remainingFraction: Number.isFinite(fraction) && fraction >= 0 && fraction <= 1 ? fraction : null,
          resetsAt: reset > 0 ? reset : null,
        };
      }),
    })),
  };
}
