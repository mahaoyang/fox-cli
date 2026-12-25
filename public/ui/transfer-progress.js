// The thin bar for uploads and downloads. `set()` without a share shows that the length is still unknown.
export function createTransferProgress(track) {
  const bar = track.firstElementChild;
  function show(visible, percent) {
    track.classList.toggle('hidden', !visible);
    track.classList.toggle('is-indeterminate', visible && percent == null);
    // Cleared rather than zeroed: an inline width would override the one the waiting animation needs.
    bar.style.width = percent == null ? '' : `${percent}%`;
  }
  return { set: (percent = null) => show(true, percent), reset: () => show(false, null) };
}
