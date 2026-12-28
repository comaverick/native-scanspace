import { useEffect, useRef } from 'react';

const REACH = 16; // how far from the pointer the dots move aside, in dots
const PUSH = 3.6; // how far the nearest ones move, in dots
const HOLES = 17; // how far apart the empty holes are, about, in px
const TURN = 1100; // how long one picture takes to become the next, in ms

/** The picture at `src`, without the empty space around it. */
async function load(src) {
  const image = new Image();
  image.src = src;
  await image.decode();
  const { width, height } = image;
  const whole = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d', { willReadFrequently: true });
  whole.drawImage(image, 0, 0);
  const { data } = whole.getImageData(0, 0, width, height);
  let left = width, top = height, right = 0, bottom = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 110) continue;
    const x = (i >> 2) % width, y = Math.floor((i >> 2) / width);
    left = Math.min(left, x); right = Math.max(right, x + 1);
    top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
  }
  return { image, left, top, width: right - left, height: bottom - top };
}
/** One dot in `color`, drawn once: stamping it is many times faster than drawing thousands of circles. */
function stamp(color) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 32, height: 32 });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.arc(16, 16, 15.5, 0, 7);
  ctx.fill();
  return canvas;
}
const ease = t => 1 - (1 - t) ** 3;

/** A pegboard behind the whole page, with a cut-out picture drawn in its dots where the `.stage` stands. The dots make way for
    the pointer, and a new `src` grows out of the old one. */
export function Halftone({ src }) {
  const ref = useRef(null);
  const stage = useRef(null);
  const show = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas.getContext('2d');
    const still = matchMedia('(prefers-reduced-motion: reduce)');
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const pointer = { x: 0, y: 0, toX: 0, toY: 0, push: 0, toPush: 0 };
    let image, look, dots = [], cols = 0, gap = 9, atX = 0, atY = 0, width = 0, height = 0, start = 0, frame = 0, isWhole = false;

    /** Reads the picture at one pixel per dot. `keep` grows it out of the dots now shown. */
    function measure(keep) {
      const box = canvas.getBoundingClientRect(), place = stage.current.getBoundingClientRect();
      if (!image || !place.width || !place.height) return;
      const before = keep ? dots.map(d => d.to) : [];
      const sharp = Math.min(devicePixelRatio, 2);
      width = box.width;
      height = box.height;
      canvas.width = width * sharp;
      canvas.height = height * sharp;
      ctx.setTransform(sharp, 0, 0, sharp, 0, 0);
      isWhole = false;
      const fit = Math.min(place.width / image.width, place.height / image.height);
      gap = Math.max(3.6, Math.min(9, image.height * fit / 62));
      const every = Math.max(1, Math.round(HOLES / gap));
      // An odd number of rows and columns puts a hole in the very middle, so the edges are alike.
      const odd = length => Math.ceil((length / gap - 1) / 2) * 2 + 1;
      cols = odd(width);
      const rows = odd(height);
      atX = (width - cols * gap) / 2;
      atY = (height - rows * gap) / 2;
      const small = Object.assign(document.createElement('canvas'), { width: cols, height: rows }).getContext('2d', { willReadFrequently: true });
      small.imageSmoothingQuality = 'high';
      const w = image.width * fit / gap, h = image.height * fit / gap;
      small.drawImage(image.image, image.left, image.top, image.width, image.height, (place.left - box.left + place.width / 2 - atX) / gap - w / 2, (place.top - box.top + place.height / 2 - atY) / gap - h / 2, w, h);
      const { data } = small.getImageData(0, 0, cols, rows);
      const style = getComputedStyle(canvas);
      look = { ink: stamp(style.color), orange: stamp(style.borderBottomColor), hole: style.borderTopColor };
      const onDark = Number(style.color.match(/[\d.]+/)[0]) > 128;
      dots = Array.from({ length: cols * rows }, (_, i) => {
        const [r, g, b, a] = data.subarray(i * 4, i * 4 + 4);
        const light = (0.3 * r + 0.59 * g + 0.11 * b) / 255;
        const orange = a > 110 && r - b > 70;
        const size = a < 110 ? 0 : orange ? 0.5 : onDark ? 0.16 + light * 0.62 : 0.54 - light * 0.44;
        const col = i % cols, row = Math.floor(i / cols);
        const x = atX + (col + 0.5) * gap, y = atY + (row + 0.5) * gap;
        const hole = (col - (cols - 1) / 2) % every === 0 && (row - (rows - 1) / 2) % every === 0;
        // The change runs over the picture from the lower left.
        const along = ((x + box.left - place.left) / place.width + (place.bottom - y - box.top) / place.height) / 2;
        return { x, y, hole, wait: Math.min(1, Math.max(0, along)) * 0.55, from: before[i] ?? 0, to: Math.min(0.54, size), orange };
      });
    }

    function draw(now) {
      frame = 0;
      if (!look) return;
      const t = still.matches ? 1 : Math.min(1, (now - start) / TURN);
      const last = { x: pointer.x, y: pointer.y };
      pointer.x += (pointer.toX - pointer.x) * 0.16;
      pointer.y += (pointer.toY - pointer.y) * 0.16;
      pointer.push += (pointer.toPush - pointer.push) * 0.1;
      // Once the picture stands, only the dots around the pointer change.
      const reach = REACH * gap;
      const cells = (from, to, at, most) => isWhole ? [Math.max(0, Math.floor((Math.min(from, to) - at) / gap - REACH - 1)), Math.min(most, Math.ceil((Math.max(from, to) - at) / gap + REACH + 1))] : [0, most];
      const [left, right] = cells(last.x, pointer.x, atX, cols);
      const [top, bottom] = cells(last.y, pointer.y, atY, dots.length / cols);
      isWhole = t === 1;
      ctx.save();
      ctx.beginPath();
      ctx.rect(atX + left * gap, atY + top * gap, (right - left) * gap, (bottom - top) * gap);
      ctx.clip();
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = look.hole;
      for (let row = top; row < bottom; row++) for (let col = left; col < right; col++) {
        const d = dots[row * cols + col];
        const size = t === 1 ? d.to : d.from + (d.to - d.from) * ease(Math.min(1, Math.max(0, (t - d.wait) / 0.45)));
        if (size < 0.09 && !d.hole) continue;
        let { x, y } = d;
        if (pointer.push > 0.01) {
          const dx = x - pointer.x, dy = y - pointer.y, far = Math.hypot(dx, dy);
          if (far < reach && far > 0) {
            const move = (1 - far / reach) ** 2 * PUSH * gap * pointer.push;
            x += dx / far * move;
            y += dy / far * move;
          }
        }
        const r = size * gap;
        if (size < 0.09) ctx.fillRect(x - 1, y - 1, 2, 2);
        else ctx.drawImage(d.orange ? look.orange : look.ink, x - r, y - r, r * 2, r * 2);
      }
      ctx.restore();
      const isMoving = Math.abs(pointer.toPush - pointer.push) > 0.005 || pointer.push > 0.01 && Math.hypot(pointer.toX - pointer.x, pointer.toY - pointer.y) > 0.3;
      if (t < 1 || isMoving) again();
    }
    const again = () => { frame ||= requestAnimationFrame(draw); };

    const follow = e => {
      if (still.matches || e.pointerType === 'touch') return;
      const box = canvas.getBoundingClientRect();
      pointer.toX = e.clientX - box.left;
      pointer.toY = e.clientY - box.top;
      if (pointer.push < 0.02) {
        Object.assign(pointer, { x: pointer.toX, y: pointer.toY });
        isWhole = false;
      }
      pointer.toPush = 1;
      again();
    };
    const leave = () => { pointer.toPush = 0; again(); };
    const redo = () => { measure(false); start = 0; again(); };
    const size = new ResizeObserver(redo);
    size.observe(canvas);
    size.observe(stage.current);
    dark.addEventListener('change', redo);
    // Light or dark chosen in the settings, maybe in another tab
    const theme = new MutationObserver(redo);
    theme.observe(document.documentElement, { attributeFilter: ['data-theme'] });
    addEventListener('pointermove', follow);
    document.documentElement.addEventListener('pointerleave', leave);

    let wanted;
    show.current = async next => {
      wanted = next;
      const loaded = await load(next).catch(() => null);
      if (!loaded || wanted !== next) return;
      const isFirst = !image;
      image = loaded;
      measure(!isFirst);
      start = performance.now();
      again();
    };
    return () => {
      wanted = null;
      cancelAnimationFrame(frame);
      size.disconnect();
      dark.removeEventListener('change', redo);
      theme.disconnect();
      removeEventListener('pointermove', follow);
      document.documentElement.removeEventListener('pointerleave', leave);
    };
  }, []);

  useEffect(() => { show.current(src); }, [src]);

  return <><canvas ref={ref} className="halftone" aria-hidden="true" /><div ref={stage} className="stage" /></>;
}
