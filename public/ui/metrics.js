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

    // Small text snaps its baseline to whole pixels, so attachment chips take theirs from a real one.
    const chip = document.createElement('span');
    chip.className = 'prompt-file';
    chip.style.cssText = 'position:absolute;visibility:hidden;font-size:var(--font-size-12)';
    chip.innerHTML = '<span class="prompt-file-name"><span class="prompt-file-stem">图片<i style="display:inline-block"></i></span></span>';
    document.body.append(chip);
    const name = chip.firstChild.getBoundingClientRect(), baseline = chip.querySelector('i').getBoundingClientRect().bottom;
    const fontSize = Number.parseFloat(getComputedStyle(chip).fontSize);
    chip.remove();
    const offset = (baseline - name.top - name.height / 2) / fontSize - cjkInkCenter / size;
    if (Math.abs(offset) < .25) document.documentElement.style.setProperty('--chip-cjk-offset', `${offset.toFixed(4)}em`);
  } catch {}
}
