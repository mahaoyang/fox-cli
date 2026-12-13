export const backgroundTaskName = 'start_background_task';
export const backgroundDefaults = [
  'Unless the user specifies otherwise, default to background for long FFmpeg jobs, Remotion Studio preview servers and slow noninteractive packaging.',
  'This includes wails build, wails3 package, electron-builder, electron-packager, electron-forge make/package and scripts wrapping these builds.',
  'Keep interactive commands, help, version checks, probes and quick frame grabs in foreground.',
].join(' ');
export const backgroundTaskDescription = backgroundDefaults + ' Register a mounted tool job in the Fox background panel and keep it running across Fox exit. Pass a command that keeps running until the job ends, without shell detachment. Report registration after a successful response. Retry with the same requestId and arguments. Check preview readiness separately.';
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
