import { expertActions, expertEditFields, expertFields } from './expert-guide.mjs';

export const expertTool = {
  name: 'fox_expert',
  description: 'Manage Fox experts according to user intent. Use help for topics and help(topic) for parameters, examples and related actions. Use list and tasks for live capabilities. self is the manager.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['action'],
    properties: {
      action: { type: 'string', enum: expertActions },
      topic: { type: 'string' },
      tagId: { type: 'string' }, targetId: { type: 'string' }, revision: { type: 'integer' },
      expertIds: { type: 'array', minItems: 1, items: { type: 'string' } },
      edits: { type: 'array', minItems: 1, items: {
        type: 'object', additionalProperties: false, required: ['expertId', 'field', 'text'],
        properties: { expertId: { type: 'string' }, field: { type: 'string', enum: expertEditFields }, text: { type: 'string' } },
      } },
      cursor: { type: 'string' }, field: { type: 'string', enum: expertFields },
      expertId: { type: 'string' }, role: { type: 'string' }, jobId: { type: 'string' }, text: { type: 'string' },
    },
  },
};
