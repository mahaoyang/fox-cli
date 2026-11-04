// Explicit mutation boundary: reads never imply changes. Reassign even on a
// partially failed edit so a persistence adapter can retain every mutation.
export function editHistory(entry, edit) {
  const events = entry.events || [];
  try { return edit(events); }
  finally { entry.events = events; }
}
export function appendHistory(entry, ...packets) {
  return editHistory(entry, events => events.push(...packets));
}
