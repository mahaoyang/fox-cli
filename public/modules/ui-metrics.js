// CSS tokens own geometry; pointer positioning reads the same values as styling.
export function uiPixels(name, element = document.documentElement) {
  const value = Number.parseFloat(getComputedStyle(element).getPropertyValue(name));
  return Number.isFinite(value) ? value : 0;
}
