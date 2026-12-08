// Providers choose their own native background API.
export const backgroundGuidance = [
  'Choose foreground or background based on what must complete before the next useful step.',
  'Keep short prerequisites, synchronous checks, and interactive commands in the foreground when their results are needed immediately.',
  'Use native background execution for persistent services, previews, watchers, and long independent jobs.',
  'For a service, make a separate bounded readiness check and report its usable URL or startup failure.',
  'For a finite background job that gates a later step, explain what is pending, then resume from the native completion notification.',
  'Report completion only after checking the result.',
].join(' ');
