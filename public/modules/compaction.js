import { api } from './api.js';

// Retry only status reads. A lost submission response must never start a second compaction.
export async function runCompaction(profileId, sessionId, { request = api, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), jobId = crypto.randomUUID(), now = Date.now } = {}) {
  const endpoint = `/api/instances/${encodeURIComponent(profileId)}/compact`;
  const statusUrl = `${endpoint}?${new URLSearchParams({ sessionId, jobId })}`;
  const deadline = now() + 180000;
  let job;
  try { job = await request(endpoint, 'POST', { sessionId, jobId, async: true }, { timeout: 10000 }); }
  catch (error) {
    if (!(error instanceof TypeError) && error.name !== 'TimeoutError') throw error;
  }
  let failures = 0;
  while (!job || job.status === 'running') {
    if (now() >= deadline) throw new Error('压缩结果暂未确认，请检查会话状态；未重复提交压缩');
    await sleep(1000);
    try {
      job = await request(statusUrl, 'GET', undefined, { timeout: 10000, retry: false });
      failures = 0;
    } catch (error) {
      if (!(error instanceof TypeError) && error.name !== 'TimeoutError') throw error;
      if (++failures >= 5) throw new Error('与本地服务的连接中断，压缩可能仍在进行；请恢复连接后检查会话，未重复提交');
    }
  }
  return job;
}
