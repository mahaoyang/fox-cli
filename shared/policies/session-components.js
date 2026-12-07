export const sessionComponentIds = ['storybook', 'flow', 'fox-live'];

export function sessionComponentPreferences(saved, patch) {
  return Object.fromEntries(sessionComponentIds.map(id => [
    id, typeof patch?.[id] === 'boolean' ? patch[id] : saved?.[id] === true,
  ]));
}
