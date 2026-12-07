import { readFileSync } from 'node:fs';
import { readLines } from '../rpc/read-lines.mjs';

export function claudeControl(child, subtype, signal) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const abort = () => finish(new Error('Claude Code 已断开'));
    function finish(error, response) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (child.exitCode == null && !child.killed) child.kill('SIGKILL');
      if (error) reject(error);
      else resolve(response);
    }
    const timer = setTimeout(() => finish(new Error('Claude Code 查询超时')), 10000);
    timer.unref();
    child.once('error', finish);
    child.once('close', () => finish(new Error('Claude Code 未返回查询结果')));
    child.stdin.on('error', finish);
    child.stderr.resume();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) return abort();
    readLines(child.stdout, line => {
      try {
        const event = JSON.parse(line);
        if (event.type !== 'control_response' || event.response?.request_id !== 'fox') return;
        if (event.response.subtype === 'success') finish(null, event.response.response);
        else finish(new Error('当前 Claude Code 不支持此查询'));
      } catch (error) { finish(error); }
    }, finish);
    child.stdin.end(JSON.stringify({ type: 'control_request', request_id: 'fox', request: { subtype } }) + '\n');
  });
}

export function claudeUsage(data) {
  if (data?.rate_limits_available !== true) return null;
  function window(value, windowDurationMins) {
    if (!Number.isFinite(value?.utilization)) return null;
    const resetsAt = Date.parse(value.resets_at) / 1000;
    return { usedPercent: value.utilization, windowDurationMins, ...(Number.isFinite(resetsAt) ? { resetsAt } : {}) };
  }
  const primary = window(data.rate_limits?.five_hour, 300);
  const secondary = window(data.rate_limits?.seven_day, 10080);
  return primary || secondary ? {
    provider: 'claude',
    rateLimits: { planType: data.subscription_type, primary, secondary },
  } : null;
}

// Turns report both windows as they run; utilization here is a 0..1 fraction.
export function claudeStreamUsage(info) {
  const window = (value, windowDurationMins) => Number.isFinite(value?.utilization)
    ? { usedPercent: Math.round(value.utilization * 1000) / 10, windowDurationMins, ...(Number.isFinite(value.resetsAt) ? { resetsAt: value.resetsAt } : {}) }
    : null;
  const primary = window(info?.unifiedWindows?.five_hour, 300);
  const secondary = window(info?.unifiedWindows?.seven_day, 10080);
  return primary || secondary
    ? { provider: 'claude', rateLimits: { ...(primary && { primary }), ...(secondary && { secondary }) } }
    : null;
}

// Every Claude Code process saves its last successful quota read here, including
// ones started in a terminal, so this costs no request.
export function claudeCachedUsage(file) {
  try {
    const { cachedUsageUtilization: cache, oauthAccount } = JSON.parse(readFileSync(file, 'utf8'));
    if (!Number.isFinite(cache?.fetchedAtMs) || !oauthAccount?.accountUuid || cache.accountUuid !== oauthAccount.accountUuid) return null;
    const data = claudeUsage({ rate_limits_available: true, rate_limits: cache.utilization });
    return data && { ...data, fetchedAt: cache.fetchedAtMs };
  } catch { return null; }
}
