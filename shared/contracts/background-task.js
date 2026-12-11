export const backgroundTaskName = 'start_background_task';
export const backgroundTaskDescription = 'Register a mounted tool job in the Fox background panel and keep it running across Fox exit. Pass a command that keeps running until the job ends, without shell detachment. Report registration after a successful response. Retry with the same requestId and arguments. Check preview readiness separately.';
export const backgroundTaskSchema = {
  type: 'object',
  properties: {
    requestId: { type: 'string' }, toolId: { type: 'string' },
    kind: { type: 'string', enum: ['render', 'preview', 'job'] },
    title: { type: 'string' }, command: { type: 'string' },
    args: { type: 'array', items: { type: 'string' } },
  },
  required: ['requestId', 'toolId', 'kind', 'title', 'command', 'args'],
  additionalProperties: false,
};
