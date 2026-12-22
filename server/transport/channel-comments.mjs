import { sendJson, body } from './http.mjs';

// Video comments. A reply whose delivery is unknown blocks a second one until the replies are read again.
export function createChannelCommentRoutes({ channelBridge }) {
  const commentWrites = new Map();

  return async ({ req, res, url }) => {
    const commentRoute = url.pathname.match(/^\/api\/channels\/([^/]+)\/(videos|comments)\/([^/]+)\/(comments|replies)$/);
    if (!commentRoute) return;
    const [, channel, resource, target, action] = commentRoute;
    const replies = resource === 'comments' && action === 'replies';
    const video = resource === 'videos' && action === 'comments';
    const channelId = decodeURIComponent(channel);
    const targetId = decodeURIComponent(target);
    const writeKey = JSON.stringify([channelId, targetId]);
    if ((replies || video) && req.method === 'GET') {
      const pageToken = url.searchParams.get('pageToken') || '';
      const previous = replies && commentWrites.get(writeKey);
      const page = await channelBridge.listVideoComments(channelId, targetId, { replies, pageToken });
      if (previous?.uncertain && !pageToken && commentWrites.get(writeKey) === previous) {
        commentWrites.delete(writeKey);
      }
      return sendJson(res, 200, page);
    }
    if (replies && req.method === 'POST') {
      const payload = await body(req);
      const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
      if (!text || Array.from(text).length > 10000 || text.includes('\0')) {
        return sendJson(res, 400, { error: '请输入 1–10000 字的回复' });
      }
      const previous = commentWrites.get(writeKey);
      if (previous) {
        const { uncertain } = previous;
        return sendJson(res, 409, {
          code: uncertain ? 'REPLY_UNCONFIRMED' : 'REPLY_PENDING',
          error: uncertain ? '回复发送结果待核实，请先查看该评论的回复' : '这条评论已有回复正在发送',
        });
      }
      const write = { uncertain: false };
      commentWrites.set(writeKey, write);
      try {
        return sendJson(res, 200, await channelBridge.replyToVideoComment(channelId, targetId, text));
      } catch (error) {
        write.uncertain = error.code === 'REPLY_UNCONFIRMED';
        throw error;
      } finally {
        if (!write.uncertain) commentWrites.delete(writeKey);
      }
    }
  };
}
