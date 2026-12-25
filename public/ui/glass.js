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
    let parts = [{ ...hole, radii: hole.radii || [hole.radius, hole.radius, hole.radius, hole.radius] }];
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

// What an overlay shows right now. A rolling menu covers only its unrolled part (--menu-shut in popovers.css); a closing
// dialog card gives back what is below as it fades. An opening one cuts at once: masks repaint too much for every frame.
function shapeOf(overlay, closing) {
  const { left, top, right, bottom } = overlay.getBoundingClientRect(), style = getComputedStyle(overlay);
  const radius = parseFloat(style.borderTopLeftRadius) || 0, shut = Number(style.getPropertyValue('--menu-shut')) || 0;
  const hole = { left, top, right, bottom, radius, strength: closing && overlay.matches('.modal-card') ? Number(style.opacity) : 1 };
  const rolled = Math.max(0, shut * (bottom - top + 40) - 40);
  if (!rolled) return hole;
  return overlay.matches('.tab-menu') ? { ...hole, bottom: bottom - rolled, radii: [radius, radius, 0, 0] }
    : { ...hole, top: top + rolled, radii: [0, 0, radius, radius] };
}
// clip-path can only cut completely, so a partial hole is a mask.
function fadedMask(holes, origin) {
  const n = value => Math.round(value * 100) / 100;
  return [...holes.map(({ left, top, right, bottom, strength }) =>
    `linear-gradient(rgb(0 0 0 / ${n(strength)}) 0 0) ${n(left - origin.left)}px ${n(top - origin.top)}px / ${n(right - left)}px ${n(bottom - top)}px no-repeat border-box no-clip exclude`),
  'linear-gradient(#000 0 0) border-box no-clip'].join(', ');
}

export function initGlassOverlays() {
  const root = document.documentElement;
  const styled = new Map();
  let sheets = new Set(), under = new Set(), frame = 0;

  function collect() {
    const holes = new Map(), tinted = new Set();
    if (root.dataset.glass !== 'on') return { holes, tinted };
    const add = (layer, box, hole, property = 'clip-path') => {
      if (!holes.has(layer)) holes.set(layer, { box, property, list: [] });
      holes.get(layer).list.push(hole);
    };
    // A closing overlay stays until it is no longer painted.
    const open = new Set(document.querySelectorAll(OVERLAYS));
    for (const overlay of new Set([...open, ...sheets])) {
      if (!overlay.getClientRects().length) continue;
      tinted.add(overlay);
      const hole = shapeOf(overlay, !open.has(overlay));
      const visible = hole.strength > 0 && hole.right > hole.left && hole.bottom > hole.top;
      // A dialog in the top layer is above everything.
      let level = overlay.matches('dialog') ? Infinity : 0;
      for (let node = overlay; visible && node !== document.body && node.parentElement; node = node.parentElement) {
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
    }
    return { holes, tinted };
  }
  // Everything below the top modal is really blurred, not just covered by a blurred copy. Marked before the frame in which
  // the dialog itself starts to move is drawn, so that the blur and the tint begin and end together.
  function blurUnder() {
    const modals = root.dataset.glass === 'on' ? [...document.querySelectorAll('.modal:not(.hidden)')] : [];
    if (modals.length > 1) {
      const levels = new Map(modals.map(modal => [modal, zIndex(getComputedStyle(modal))]));
      modals.sort((a, b) => levels.get(a) - levels.get(b));
    }
    const covered = new Set(modals.slice(0, -1));
    if (modals.length) covered.add(root);
    for (const element of under) if (!covered.has(element)) delete element.dataset.glassUnder;
    for (const element of covered) if (!under.has(element)) element.dataset.glassUnder = '';
    under = covered;
  }
  function update() {
    frame = 0;
    const { holes, tinted } = collect();
    const next = new Map();
    for (const [layer, { box, property, list }] of holes) {
      const cut = list.filter(hole => hole.strength === 1), faded = list.filter(hole => hole.strength < 1);
      next.set(layer, { ...(cut.length && { [property]: holePath(cut, box) }), ...(faded.length && { mask: fadedMask(faded, box) }) });
    }
    for (const layer of new Set([...styled.keys(), ...next.keys()])) {
      const old = styled.get(layer) || {}, now = next.get(layer) || {};
      for (const property in old) if (!(property in now)) layer.style.removeProperty(property);
      for (const property in now) if (old[property] !== now[property]) layer.style.setProperty(property, now[property]);
      if (next.has(layer)) styled.set(layer, now); else styled.delete(layer);
    }
    for (const sheet of sheets) if (!tinted.has(sheet)) delete sheet.dataset.glassSheet;
    for (const sheet of tinted) if (!sheets.has(sheet)) sheet.dataset.glassSheet = '';
    sheets = tinted;
    // Follow entry animations, resizing and streamed content for as long as something is open.
    if (tinted.size) schedule();
  }
  function schedule() { frame ||= requestAnimationFrame(update); }
  new MutationObserver(() => { blurUnder(); schedule(); }).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'open', 'data-glass'] });
  blurUnder();
  schedule();
}
