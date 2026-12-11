export const backgroundGuidance = [
  'Keep short prerequisites and interactive commands in the foreground.',
  'When asked to run a job in the background, use the Fox task entry provided for the current turn when available.',
  'Keep the job attached to its launcher and confirm registration before reporting it as tracked by Fox.',
  'If registration is unavailable or fails, report the limitation. Do not substitute shell detachment.',
  'Use a separate bounded readiness check for services. Resume dependent work on completion and verify results before reporting success.',
].join(' ');
