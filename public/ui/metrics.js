// CSS tokens own geometry; pointer positioning reads the same values as styling.
export function uiPixels(name, element = document.documentElement) {
  const value = Number.parseFloat(getComputedStyle(element).getPropertyValue(name));
  return Number.isFinite(value) ? value : 0;
}

// Measure actual rendered CJK glyph ink center against CSS line-box center via Canvas 2D
// font metrics, exposing a dimensionless em offset for aligning adjacent icons.
export function calibrateFontMetrics() {
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const size = 100;
    const family = getComputedStyle(document.body).fontFamily || 'sans-serif';
    ctx.font = `${size}px ${family}`;

    const mCjk = ctx.measureText('中个步骤');
    if (!Number.isFinite(mCjk.fontBoundingBoxAscent) || !Number.isFinite(mCjk.actualBoundingBoxAscent)) return;

    const cjkBoxCenter = (mCjk.fontBoundingBoxAscent - mCjk.fontBoundingBoxDescent) / 2;
    const cjkInkCenter = (mCjk.actualBoundingBoxAscent - mCjk.actualBoundingBoxDescent) / 2;
    document.documentElement.style.setProperty('--icon-cjk-offset', `${((cjkBoxCenter - cjkInkCenter) / size).toFixed(4)}em`);

    // SVG bottoms share the filename baseline. Measure Han ink above that baseline.
    const center = cjkInkCenter / size;
    if (center > 0 && center < .6) document.documentElement.style.setProperty('--chip-cjk-center', `${center.toFixed(4)}em`);
  } catch {}
}
