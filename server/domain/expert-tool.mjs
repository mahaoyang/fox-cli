export const expertTool = {
  name: 'fox_expert',
  description: 'List independent sessions with list. Use describe(expertId) to read full instructions. Use expertId "self" for the current manager with describe or edit only. start(expertId,text) delegates and returns a jobId. Check live capabilities for each session. Use status or wait with that jobId. Only steer(text) when canSteer is true and cancel when canCancel is true. Wait again while starting/running. Read-only tasks(optional expertId) lists active foreground, background and queued work. history(expertId, optional cursor) reads chat newest page first, pass nextCursor until null. edit(expertId,field,optional text) changes field "title" or "description" and requires an explicit current user request. Omit text for literal changes. Supply text only when asked to compose.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['action'],
    properties: {
      action: { type: 'string', enum: ['list', 'describe', 'history', 'tasks', 'edit', 'start', 'status', 'wait', 'steer', 'cancel'] },
      cursor: { type: 'string' }, field: { type: 'string', enum: ['title', 'description'] },
      expertId: { type: 'string' }, role: { type: 'string' }, jobId: { type: 'string' }, text: { type: 'string' },
    },
  },
};
