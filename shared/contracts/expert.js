// Stored on the native thread. Older Codex threads use the previous boolean marker.
export const expertToolVersion = 2;
// Lengths use UTF-16 code units, matching HTML maxlength.
export const expertLimits = Object.freeze({ description: 32000, task: 16000, steer: 8000 });
export const expertTaskActive = status => ['starting', 'running', 'stopping'].includes(status);
