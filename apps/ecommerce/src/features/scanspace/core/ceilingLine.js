/** Where a scanned room's walls end: the ceiling's height and colour beside each of them. Same rules for every room. */

/** Steps (m) along a wall. */
const STEP = 0.1;
/** The ceiling's height beside a wall is told by this strip of it (m from the wall), over this many steps to both sides. */
const TOP_STRIP = [0.1, 0.18, 0.26, 0.34];
const TOP_ROUND = 5;

const middle = (values, share) => values.sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * share))];

/**
 * The ceiling along each of `frames` (wallFrames), from a `picture` of it from below ({ data: RGBA, w, h, minX, minZ, cell,
 * low, high }: its alpha tells how much higher than the room's height it lies there, from `low` (128) to `high` (255)), in
 * steps: [{ step (m), top, sky }]: `top` how much (m) higher it is, `sky` its colour (red, green, blue of each step, or null).
 */
export function ceilingLine(picture, frames) {
  const lines = frames.map(f => new Float32Array(Math.max(2, Math.ceil(f.length / STEP) + 1)).fill(NaN));
  if (!picture) return lines.map(line => ({ step: STEP, top: line.fill(0), sky: null }));
  const skies = lines.map(line => new Float32Array(line.length * 3));
  const { data, w, h, minX, minZ, cell, low, high } = picture;
  const every = [];
  frames.forEach((f, wall) => {
    const spots = Array.from(lines[wall], (_, i) => TOP_STRIP.flatMap(inward => {
      const along = Math.max(0.1, Math.min(f.length - 0.1, i * STEP));
      const x = Math.floor((f.x + f.ux * along + f.nx * inward - minX) / cell);
      const z = Math.floor((f.z + f.uz * along + f.nz * inward - minZ) / cell);
      const o = (z * w + x) * 4;
      return x < 0 || z < 0 || x >= w || z >= h || data[o + 3] < 128 ? [] : [o];
    }));
    lines[wall].forEach((_, i) => {
      const near = spots.slice(Math.max(0, i - TOP_ROUND), i + TOP_ROUND + 1).flat();
      if (near.length < 12) return;
      lines[wall][i] = low + (middle(near.map(o => data[o + 3]), 0.5) - 128) / 127 * (high - low);
      for (let c = 0; c < 3; c++) skies[wall][i * 3 + c] = middle(near.map(o => data[o + c]), 0.5);
      every.push(lines[wall][i]);
    });
  });
  const usual = every.length ? middle(every, 0.5) : 0;
  const smooth = lines.map(line => {
    const known = line.map(v => (Number.isNaN(v) || Math.abs(v - usual) > 0.12 ? usual : v));
    return known.map((_, i) => {
      let sum = 0;
      for (let k = -3; k <= 3; k++) sum += known[Math.max(0, Math.min(known.length - 1, i + k))];
      return sum / 7;
    });
  });
  return smooth.map((top, wall) => ({ step: STEP, top, sky: skies[wall] }));
}
