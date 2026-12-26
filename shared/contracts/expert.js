// Stored on the native thread. Older Codex threads use the previous boolean marker.
export const expertToolVersion = 5;
// Lengths use UTF-16 code units, matching HTML maxlength.
export const expertLimits = Object.freeze({ title: 80, description: 32000, task: 16000, steer: 8000, queue: 32 });
export const expertTaskActive = status => ['queued', 'starting', 'running', 'stopping'].includes(status);
