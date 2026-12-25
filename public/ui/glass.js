// Window glass shows through only as far as every layer above it is transparent, and in a see-through
// window backdrop-filter cannot hide the text underneath. So each overlay cuts its own shape out of
// whatever it covers and sits directly on the window's single tinted sheet (.app-shell).
const OVERLAYS = ['.modal:not(.hidden) > .modal-card', '.tab-menu', '.theme-select-menu', '.hover-card', '.session-tools-popover',
  '.background-task-popover', '.slash-search', '.file-search', '.effort-menu', 'dialog[open]'].map(selector => selector + ':not(.hidden)').join(',');
// These carry the sheet itself or only group layers; their children are cut instead.
const WRAPPERS = '.app-shell, .main';
// An ancestor of the overlay cannot be cut without cutting the overlay; its fill is a pseudo-element that reads --glass-cut.
const FILLED = '.composer';
const FAR = 20000;

const zIndex = style => style.position === 'static' ? 0 : Number(style.zIndex) || 0;
const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const layersOf = element => element.matches(WRAPPERS) || getComputedStyle(element).display === 'contents' ? [...element.children].flatMap(layersOf) : [element];

// Path holes that overlap would cancel out, so later ones keep only the parts not cut yet.
export function disjointHoles(holes) {
  const done = [];
  for (const hole of [...holes].sort((a, b) => (b.right - b.left) * (b.bottom - b.top) - (a.right - a.left) * (a.bottom - a.top))) {
    let parts = [{ ...hole, radii: [hole.radius, hole.radius, hole.radius, hole.radius] }];
    for (const cut of done) parts = parts.flatMap(part => subtract(part, cut));
    done.push(...parts);
  }
  return done;
}
function subtract(part, cut) {
  if (!overlaps(part, cut)) return [part];
  const { left, top, right, bottom, radii: [tl, tr, br, bl] } = part;
  const upper = Math.max(top, cut.top), lower = Math.min(bottom, cut.bottom), pieces = [];
  if (top < cut.top) pieces.push({ left, right, top, bottom: cut.top, radii: [tl, tr, 0, 0] });
  if (bottom > cut.bottom) pieces.push({ left, right, top: cut.bottom, bottom, radii: [0, 0, br, bl] });
  if (left < cut.left) pieces.push({ left, right: cut.left, top: upper, bottom: lower, radii: [upper === top ? tl : 0, 0, 0, lower === bottom ? bl : 0] });
  if (right > cut.right) pieces.push({ left: cut.right, right, top: upper, bottom: lower, radii: [0, upper === top ? tr : 0, lower === bottom ? br : 0, 0] });
  return pieces;
}
export function holePath(holes, origin) {
  const n = value => Math.round(value * 100) / 100;
  const outline = ({ left, top, right, bottom, radii }) => {
    const l = left - origin.left, t = top - origin.top, r = right - origin.left, b = bottom - origin.top;
    const [tl, tr, br, bl] = radii.map(radius => Math.min(radius, (r - l) / 2, (b - t) / 2));
    const arc = (radius, x, y) => radius ? `A${n(radius)} ${n(radius)} 0 0 1 ${n(x)} ${n(y)}` : '';
    return `M${n(l + tl)} ${n(t)}H${n(r - tr)}${arc(tr, r, t + tr)}V${n(b - br)}${arc(br, r - br, b)}H${n(l + bl)}${arc(bl, l, b - bl)}V${n(t + tl)}${arc(tl, l + tl, t)}Z`;
  };
  return `path(evenodd, "M${-FAR} ${-FAR}H${FAR}V${FAR}H${-FAR}Z${disjointHoles(holes).map(outline).join('')}")`;
}

export function initGlassOverlays() {
  const root = document.documentElement;
  const cuts = new Map();
  let sheets = new Set(), under = new Set(), frame = 0;

  function collect() {
    const holes = new Map(), found = new Set(), modals = [];
    if (root.dataset.glass !== 'on') return { holes, found, modals };
    const add = (layer, box, hole, property = 'clip-path') => {
      if (!holes.has(layer)) holes.set(layer, { box, property, list: [] });
      holes.get(layer).list.push(hole);
    };
    for (const overlay of document.querySelectorAll(OVERLAYS)) {
      const rect = overlay.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      found.add(overlay);
      const hole = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, radius: parseFloat(getComputedStyle(overlay).borderTopLeftRadius) || 0 };
      // A dialog in the top layer is above everything.
      let level = overlay.matches('dialog') ? Infinity : 0;
      for (let node = overlay; node !== document.body && node.parentElement; node = node.parentElement) {
        level = Math.max(level, zIndex(getComputedStyle(node)));
        if (node !== overlay && node.matches(FILLED)) {
          // The pseudo-element starts inside the border.
          const box = node.getBoundingClientRect();
          add(node, { left: box.left + node.clientLeft, top: box.top + node.clientTop }, hole, '--glass-cut');
        }
        for (const sibling of node.parentElement.children) {
          if (sibling === node) continue;
          for (const layer of layersOf(sibling)) {
            const box = layer.getBoundingClientRect();
            if (!box.width || !box.height || !overlaps(box, hole)) continue;
            const z = zIndex(getComputedStyle(layer));
            if (z > level || (level && z === level && node.compareDocumentPosition(layer) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
            add(layer, box, hole);
          }
        }
      }
      if (overlay.matches('.modal-card')) modals.push({ modal: overlay.parentElement, level });
    }
    modals.sort((a, b) => a.level - b.level);
    return { holes, found, modals };
  }
  function update() {
    frame = 0;
    const { holes, found, modals } = collect();
    for (const [layer, cut] of cuts) if (holes.get(layer)?.property !== cut.property) { layer.style.removeProperty(cut.property); cuts.delete(layer); }
    for (const [layer, { box, property, list }] of holes) {
      const path = holePath(list, box);
      if (cuts.get(layer)?.path !== path) { layer.style.setProperty(property, path); cuts.set(layer, { property, path }); }
    }
    // A closing overlay keeps its tint until it has faded out, or its opaque fill would flash.
    const fading = root.dataset.glass === 'on' ? [...sheets].filter(sheet => !found.has(sheet) && sheet.getClientRects().length) : [];
    const tinted = new Set([...found, ...fading]);
    for (const sheet of sheets) if (!tinted.has(sheet)) delete sheet.dataset.glassSheet;
    for (const sheet of tinted) if (!sheets.has(sheet)) sheet.dataset.glassSheet = '';
    sheets = tinted;
    // Everything below the top modal is really blurred, not just covered by a blurred copy.
    const covered = new Set(modals.slice(0, -1).map(({ modal }) => modal));
    if (modals.length) covered.add(root);
    for (const element of under) if (!covered.has(element)) delete element.dataset.glassUnder;
    for (const element of covered) if (!under.has(element)) element.dataset.glassUnder = '';
    under = covered;
    // Follow entry animations, resizing and streamed content for as long as something is open.
    if (tinted.size) schedule();
  }
  function schedule() { frame ||= requestAnimationFrame(update); }
  new MutationObserver(schedule).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'open', 'data-glass'] });
  schedule();
}
