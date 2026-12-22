import { actionResult } from '../result.mjs';

export function createAccountUsageQuery({ readUsage }) {
  return async (id, item) => {
    const result = await readUsage(id, item);
    if (!result) return actionResult(409, { error: '当前 CLI 未提供用量查询' });
    if (!result.success || !result.data) {
      return actionResult(502, { error: result.message || '当前 CLI 未返回用量数据' });
    }
    return actionResult(200, { usage: result.data });
  };
}
