import { grow } from './wallPaint.js';

/**
 * Things lying on the floor that are as flat and as dark as a shadow. A shadow or a stain is told from them by two signs:
 * nothing of it stands up a little with floor on all sides (the shade at a piece's foot lies against something taller), and it
 * never is a thin line that goes right round a bit of floor (the rim of a steering wheel, a coiled cable).
 */

/** Darker than this against the floor round it, or its tint this far off, a spot is none of the floor. */
const DARK = 0.72;
const TINT = 0.06;
/** So much of a thing (m2) stands at least so high (m) over the floor, and nothing at it higher than TALL (m). */
const RAISED = 0.012;
const RAISED_AREA = 0.004;
export const TALL = 0.12;
/** Its size with all it goes round (m2), and how much of the edge round it is floor. */
const LEAST = 0.015;
const MOST = 0.35;
const FLOOR_ROUND = 0.85;
/** A line is at most this wide (squares to each side of its middle), and this much darker than the floor on both sides. */
const LINE = 2;
const LINE_DARK = 0.82;
/** One that goes round at least so much floor (m2) is a thing, also with something tall on it. */
const GOES_ROUND = 0.01;

const luma = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b + 1;

/** The largest (`way` 1) or smallest (-1) value within `r` squares of each. */
function* reachOf(values, w, h, r, way) {
  let from = values;
  for (const [n, step] of [[w, 1], [h, w]]) {
    const to = new Float32Array(from.length);
    for (let k = 0; k < to.length; k++) {
      const at = step === 1 ? k % w : Math.floor(k / w);
      let best = from[k];
      for (let d = Math.max(-r, -at); d <= Math.min(r, n - 1 - at); d++) best = way > 0 ? Math.max(best, from[k + d * step]) : Math.min(best, from[k + d * step]);
      to[k] = best;
      if (k % 12000 === 11999) yield;
    }
    from = to;
  }
  return from;
}

/** The patches of `cells` with all they go round: lists of squares. */
function* patchesOf(cells, w, h) {
  const outside = new Uint8Array(w * h);
  const list = [];
  const reach = k => {
    if (outside[k] || cells[k]) return;
    outside[k] = 1;
    list.push(k);
  };
  for (let x = 0; x < w; x++) {
    reach(x);
    reach((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    reach(y * w);
    reach(y * w + w - 1);
  }
  let since = 0;
  const beside = k => [k % w ? k - 1 : -1, k % w < w - 1 ? k + 1 : -1, k - w, k + w < w * h ? k + w : -1].filter(to => to >= 0);
  while (list.length) {
    beside(list.pop()).forEach(reach);
    if (++since % 4000 === 0) yield;
  }
  const mine = new Uint8Array(w * h);
  const patches = [];
  for (let from = 0; from < mine.length; from++) {
    if (outside[from] || mine[from]) continue;
    const patch = [from];
    const edge = [];
    mine[from] = 1;
    for (let n = 0; n < patch.length; n++) {
      for (const to of beside(patch[n])) {
        if (outside[to]) edge.push(to);
        else if (!mine[to]) {
          mine[to] = 1;
          patch.push(to);
        }
      }
      if (++since % 4000 === 0) yield;
    }
    patches.push({ patch, edge });
  }
  return patches;
}

/**
 * In steps, on a picture of the floor from above (`w` x `h` squares `size` m wide): `pixels` its colours (RGBA, clear where
 * nothing lies low), `floorAt(k, c)` the floor's own colour round square k, `rise` how high (m) what lies there stands over
 * the floor, `tall` 1 where more than TALL stands over it. Returns 1 for each square of such a thing and right beside it,
 * or null when there is none.
 */
export function* floorThings({ pixels, w, h, size }, floorAt, rise, tall) {
  const odd = new Uint8Array(w * h);
  const light = new Float32Array(w * h);
  for (let k = 0; k < odd.length; k++) {
    if (k % 8000 === 7999) yield;
    if (pixels[k * 4 + 3] < 128) continue;
    const [r, g, b] = [pixels[k * 4], pixels[k * 4 + 1], pixels[k * 4 + 2]];
    const [fr, fg, fb] = [floorAt(k, 0), floorAt(k, 1), floorAt(k, 2)];
    const [all, floor] = [r + g + b + 3, fr + fg + fb + 3];
    const tint = Math.hypot((r + 1) / all - (fr + 1) / floor, (g + 1) / all - (fg + 1) / floor, (b + 1) / all - (fb + 1) / floor);
    light[k] = luma(r, g, b) / luma(fr, fg, fb);
    odd[k] = tint > TINT || light[k] < DARK || rise[k] > RAISED ? 1 : 0;
  }
  const out = new Uint8Array(w * h);
  let any = false;
  const isFloor = k => light[k] > 0 && !tall[k];
  const take = (cells, patch) => {
    any = true;
    for (const k of patch) if (cells[k]) out[k] = 1;
  };
  const raised = yield* grow(yield* grow(odd, w, h, 1), w, h, 1, 0);
  for (const { patch, edge } of yield* patchesOf(raised, w, h)) {
    const area = patch.length * size * size;
    if (area < LEAST || area > MOST || patch.some(k => tall[k]) || edge.filter(isFloor).length < FLOOR_ROUND * edge.length) continue;
    if (patch.filter(k => rise[k] > RAISED).length * size * size >= RAISED_AREA) take(raised, patch);
  }
  // (what is not seen has no brightness: 0 for the brightest round a square, and no end to it)
  const round = yield* reachOf(yield* reachOf(light, w, h, LINE, 1), w, h, LINE, -1);
  const line = light.map((v, k) => (v > 0 && v < LINE_DARK * round[k] ? 1 : 0));
  const bright = k => luma(pixels[k * 4], pixels[k * 4 + 1], pixels[k * 4 + 2]);
  for (const { patch, edge } of yield* patchesOf(line, w, h)) {
    const area = patch.length * size * size;
    if (area < LEAST || area > MOST) continue;
    // (floor inside is as bright as outside: a dark patch only has a darker rim)
    const beside = edge.filter(isFloor).map(bright).sort((a, b) => a - b);
    const within = patch.filter(k => !line[k] && light[k] > 0 && !odd[k] && bright(k) > DARK * beside[beside.length >> 1]).length * size * size;
    if (within >= GOES_ROUND) take(line, patch);
  }
  return any ? yield* grow(out, w, h, 1) : null;
}
