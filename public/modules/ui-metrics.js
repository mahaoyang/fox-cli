// CSS tokens own geometry; pointer positioning reads the same values as styling.
export function uiPixels(name, element = document.documentElement) {
  const value = Number.parseFloat(getComputedStyle(element).getPropertyValue(name));
  return Number.isFinite(value) ? value : 0;
}

// Measure actual rendered CJK vs Latin glyph ink centers against CSS line-box / x-height
// via Canvas 2D font metrics, exposing dimensionless em offsets as CSS custom properties.
export function calibrateFontMetrics() {
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const size = 100;
    const family = getComputedStyle(document.body).fontFamily || 'sans-serif';
    ctx.font = `${size}px ${family}`;

    const mCjk = ctx.measureText('中个步骤');
    const mX = ctx.measureText('x');
    const mLat = ctx.measureText('image.png');
    if (!Number.isFinite(mCjk.fontBoundingBoxAscent) || !Number.isFinite(mCjk.actualBoundingBoxAscent)) return;

    const cjkBoxCenter = (mCjk.fontBoundingBoxAscent - mCjk.fontBoundingBoxDescent) / 2;
    const cjkInkCenter = (mCjk.actualBoundingBoxAscent - mCjk.actualBoundingBoxDescent) / 2;
    const xCenter = mX.actualBoundingBoxAscent / 2;
    const latBoxCenter = (mLat.fontBoundingBoxAscent - mLat.fontBoundingBoxDescent) / 2;
    const latInkCenter = (mLat.actualBoundingBoxAscent - mLat.actualBoundingBoxDescent) / 2;

    const root = document.documentElement.style;
    root.setProperty('--icon-cjk-offset', `${((cjkBoxCenter - cjkInkCenter) / size).toFixed(4)}em`);
    root.setProperty('--chip-cjk-offset', `${((xCenter - cjkInkCenter) / size).toFixed(4)}em`);
    root.setProperty('--chip-icon-offset', `${((latBoxCenter - latInkCenter) / size).toFixed(4)}em`);
  } catch {}
}
