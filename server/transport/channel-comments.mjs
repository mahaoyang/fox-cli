import { sendJson, body } from './http.mjs';

export function createChannelCommentRoutes({ channelBridge }) {
  return async ({ req, res, url }) => {
    const commentRoute = url.pathname.match(/^\/api\/channels\/([^/]+)\/(videos|comments)\/([^/]+)\/(comments|replies)$/);
    if (!commentRoute) return;
    const [, channel, resource, target, action] = commentRoute;
    const replies = resource === 'comments' && action === 'replies';
    const video = resource === 'videos' && action === 'comments';
    const channelId = decodeURIComponent(channel);
    const targetId = decodeURIComponent(target);
    if ((replies || video) && req.method === 'GET') {
      const pageToken = url.searchParams.get('pageToken') || '';
      const pageSize = url.searchParams.get('pageSize');
      const order = url.searchParams.get('order');
      if ((pageSize !== null && !/^(?:[1-9]\d?|100)$/.test(pageSize)) ||
          (order !== null && (replies || !['time', 'relevance'].includes(order)))) {
        return sendJson(res, 400, { error: '评论分页或排序参数无效' });
      }
      const page = await channelBridge.listVideoComments(channelId, targetId, { replies, pageToken, pageSize, order });
      return sendJson(res, 200, page);
    }
    if (replies && req.method === 'POST') {
      const payload = await body(req);
      const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
      if (!text || Array.from(text).length > 10000 || text.includes('\0')) {
        return sendJson(res, 400, { error: '请输入 1–10000 字的回复' });
      }
      return sendJson(res, 200, await channelBridge.replyToVideoComment(channelId, targetId, text));
    }
  };
}
