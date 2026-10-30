(function (root) {
  const valid = tone => tone === 'light' || tone === 'dark';
  const policy = {
    preference: tone => valid(tone) ? tone : null,
    resolve: (preference, systemDark) => valid(preference) ? preference : systemDark ? 'dark' : 'light',
    background: tone => tone === 'dark' ? '#0d0e0a' : '#eee7d9',
  };
  if (typeof module === 'object' && module.exports) module.exports = policy;
  else root.foxTheme = policy;
})(globalThis);
