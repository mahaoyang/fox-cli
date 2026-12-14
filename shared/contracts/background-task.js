export const backgroundTaskName = 'start_background_task';
export const backgroundSummary = 'Unless the user specifies otherwise, default to background for ASR transcription, long FFmpeg jobs, Remotion Studio preview servers and slow noninteractive packaging.';
export const backgroundDefaults = [
  backgroundSummary,
  'ASR includes speech-to-text and word timestamp extraction via asr.py, Whisper, faster-whisper or wrappers, even when later steps need the output.',
  'Packaging includes wails build, wails3 package, electron-builder, electron-packager, electron-forge make/package and scripts wrapping these builds.',
  'Keep interactive commands, help, version checks, probes, reading existing transcripts and quick frame grabs in foreground.',
].join(' ');
export const backgroundTaskDescription = backgroundDefaults + ' Register a mounted tool job in the Fox background panel and keep it running across Fox exit. Pass a command that keeps running until the job ends, without shell detachment. For ASR use kind job and name the input in the title. Report registration after a successful response. Retry with the same requestId and arguments. Check preview readiness separately.';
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
