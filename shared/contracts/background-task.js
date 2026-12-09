export const backgroundTaskName = 'start_background_task';
export const backgroundTaskDescription = 'Register a mounted tool task that must survive exiting Fox. Reuse the same requestId and declaration when checking a retry. Keep preview services in the foreground of their own host and verify readiness separately.';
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
