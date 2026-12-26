export const expertTool = {
  name: 'fox_expert',
  description: 'List independent sessions with list. Use describe(expertId) to read full instructions. Use expertId "self" for the current manager with describe, edit, settings or set. Read composer choices with settings(expertId,optional field). Use set(expertId,field,text) only for fields currently returned by settings. Use start(expertId,text) only when canStart. queue(expertId,text) when canQueue runs each item as a separate later turn. Both return a jobId. For immediate insertion into any active reply use steer(expertId,jobId=steerJobId,text) only when canSteer. Independent insertions return accepted, track via tasks and history. Never auto-retry. Use status or wait for start/queue jobs. Cancel only when canCancel. Wait again while queued/starting/running. For an independent reply only, cancel requires explicit user authorization, expertId, and jobId set to the authorized taskId from tasks with canCancel=true. Read-only tasks(optional expertId) lists active foreground, background and queued work. history(expertId, optional cursor) reads chat newest page first, pass nextCursor until null. edit(expertId,field,optional text) changes field "title" or "description" and requires an explicit current user request. Omit text for literal changes. Supply text only when asked to compose.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['action'],
    properties: {
      action: { type: 'string', enum: ['list', 'describe', 'history', 'tasks', 'edit', 'settings', 'set', 'start', 'queue', 'status', 'wait', 'steer', 'cancel'] },
      cursor: { type: 'string' }, field: { type: 'string', enum: ['title', 'description', 'model', 'effort', 'speed', 'account', 'usage', 'autoCompact', 'threshold', 'compact', 'stopBackground', 'tools', 'toolOn', 'toolOff', 'channel', 'playlists'] },
      expertId: { type: 'string' }, role: { type: 'string' }, jobId: { type: 'string' }, text: { type: 'string' },
    },
  },
};
