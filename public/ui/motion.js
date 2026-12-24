// Shared timing for positional feedback. Read the live preference at the point of interaction.
export const slideTiming = { duration: 220, easing: 'cubic-bezier(.22, 1, .36, 1)' };
let preference;
export function prefersReducedMotion() {
  preference ??= matchMedia('(prefers-reduced-motion: reduce)');
  return preference.matches;
}
