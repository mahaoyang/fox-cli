// Lengths use UTF-16 code units, matching HTML maxlength.
export const expertLimits = Object.freeze({ description: 32000, task: 16000, steer: 8000 });
export const expertTaskActive = status => ['starting', 'running', 'stopping'].includes(status);
