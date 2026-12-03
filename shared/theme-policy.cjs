(function (root) {
  const valid = tone => tone === 'light' || tone === 'dark';
  const materials = ['none', 'acrylic', 'mica', 'tabbed'];
  const policy = {
    materials,
    preference: tone => valid(tone) ? tone : null,
    resolve: (preference, systemDark) => valid(preference) ? preference : systemDark ? 'dark' : 'light',
    background: tone => tone === 'dark' ? '#0d0e0a' : '#eee7d9',
    material: value => materials.includes(value) ? value : 'acrylic',
    opacity: value => {
      const n = Number(value);
      return Number.isFinite(n) ? Math.max(20, Math.min(100, Math.round(n))) : 80;
    },
  };
  if (typeof module === 'object' && module.exports) module.exports = policy;
  else root.foxTheme = policy;
})(globalThis);
