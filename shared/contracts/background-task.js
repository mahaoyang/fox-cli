export const backgroundTaskName = 'start_background_task';
export const backgroundTaskDescription = 'Run a mounted tool task across Fox exit. Retry with the same requestId and arguments. Keep previews in the foreground of their host and check readiness separately.';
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
