// Shared timing for positional feedback. Read the live preference at the point of interaction.
export const slideTiming = { duration: 220, easing: 'cubic-bezier(.22, 1, .36, 1)' };
// What is replaced fades out the same way everywhere: the open conversation and the fill of its tab leave together.
export const fadeOutTiming = { duration: 180, easing: 'ease-in-out' };
// The composer closing and the rows moving up with it share one curve, so they travel together.
export const settleEasing = 'cubic-bezier(.2, .8, .2, 1)';
let preference;
export function prefersReducedMotion() {
  preference ??= matchMedia('(prefers-reduced-motion: reduce)');
  return preference.matches;
}
