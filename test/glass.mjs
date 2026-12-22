import assert from 'node:assert/strict';
import { disjointHoles, holePath } from '../public/ui/glass.js';

const hole = (left, top, right, bottom, radius = 0) => ({ left, top, right, bottom, radius });
const covers = (rects, x, y) => rects.filter(r => x > r.left && x < r.right && y > r.top && y < r.bottom).length;
// Even-odd cuts cancel where they overlap, so every covered point must belong to exactly one piece.
for (const holes of [
  [hole(0, 0, 10, 10), hole(20, 20, 30, 30)],
  [hole(0, 0, 100, 100, 14), hole(20, 20, 40, 40, 6)],
  [hole(0, 0, 100, 100, 14), hole(80, 80, 140, 120, 6), hole(-10, 40, 120, 60)],
]) {
  const pieces = disjointHoles(holes);
  for (let x = -20.5; x < 150; x += 3) for (let y = -20.5; y < 150; y += 3) assert.equal(covers(pieces, x, y), Math.min(1, covers(holes, x, y)), `${x},${y}`);
}
assert.match(holePath([hole(10, 20, 30, 40, 4)], { left: 5, top: 5 }), /^path\(evenodd, "M.+Z?M9 15H21A4 4 0 0 1 25 19V31A4 4 0 0 1 21 35H9A4 4 0 0 1 5 31V19A4 4 0 0 1 9 15Z"\)$/);
console.log('PASS: overlay cut-outs stay disjoint and follow rounded corners');
