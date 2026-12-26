export const expertTool = {
  name: 'fox_expert',
  description: 'List independent sessions with list. Use describe(expertId) to read full instructions. start(expertId,text) delegates and returns a jobId. Use status, wait, steer(text) or cancel with that jobId. Wait again while starting/running.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['action'],
    properties: {
      action: { type: 'string', enum: ['list', 'describe', 'start', 'status', 'wait', 'steer', 'cancel'] },
      expertId: { type: 'string' }, role: { type: 'string' }, jobId: { type: 'string' }, text: { type: 'string' },
    },
  },
};
