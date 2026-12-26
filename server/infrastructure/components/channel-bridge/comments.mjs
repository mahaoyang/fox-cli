// A lost receipt requires a new first-page read before retrying the same reply.
export function createChannelComments({ runBridge }) {
  const writes = new Map();
  const unconfirmed = () => Object.assign(new Error('回复发送结果待核实，请先查看该评论的回复'),
    { code: 'REPLY_UNCONFIRMED', status: 409 });

  async function listVideoComments(channelId, targetId, { replies = false, pageToken = '', pageSize, order } = {}) {
    const args = ['comments', replies ? 'replies' : 'list', `--page-token=${pageToken}`];
    if (pageSize != null) args.push(`--page-size=${pageSize}`);
    if (order != null) args.push(`--order=${order}`);
    const key = JSON.stringify([channelId, targetId]);
    const previous = replies && !pageToken && writes.get(key);
    const reconcile = previous?.uncertain;
    const page = await runBridge([...args, '--', channelId, targetId], { channelId });
    if (reconcile && writes.get(key) === previous) writes.delete(key);
    return page;
  }

  async function replyToVideoComment(channelId, parentId, text) {
    const key = JSON.stringify([channelId, parentId]);
    const previous = writes.get(key);
    if (previous?.uncertain) throw unconfirmed();
    if (previous) throw Object.assign(new Error('这条评论已有回复正在发送'), { code: 'REPLY_PENDING', status: 409 });
    const write = { uncertain: false };
    writes.set(key, write);
    try {
      return await runBridge(['comments', 'reply', `--text=${text}`, '--', channelId, parentId], { channelId, confirmed: true });
    } catch (error) {
      write.uncertain = ['BRIDGE_NO_RESPONSE', 'REPLY_UNCONFIRMED'].includes(error.code);
      if (write.uncertain) throw unconfirmed();
      throw error;
    } finally {
      if (!write.uncertain) writes.delete(key);
    }
  }

  return { listVideoComments, replyToVideoComment };
}
