import { useEffect, useRef } from 'react';

const REACH = 150; // how far from the pointer the dots move aside, in px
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

/** A cut-out picture drawn in dots, as on a pegboard. The dots make way for the pointer, and a new `src` grows out of the old one. */
export function Halftone({ src }) {
  const ref = useRef(null);
  const show = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas.getContext('2d');
    const still = matchMedia('(prefers-reduced-motion: reduce)');
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const pointer = { x: 0, y: 0, toX: 0, toY: 0, push: 0, toPush: 0 };
    let image, look, dots = [], cols = 0, gap = 10, width = 0, height = 0, start = 0, frame = 0, isWhole = false;

    /** Reads the picture at one pixel per dot. `keep` grows it out of the dots now shown. */
    function measure(keep) {
      const box = canvas.getBoundingClientRect();
      if (!image || !box.width || !box.height) return;
      const before = keep ? dots.map(d => d.to) : [];
      const sharp = Math.min(devicePixelRatio, 2);
      width = box.width;
      height = box.height;
      canvas.width = width * sharp;
      canvas.height = height * sharp;
      ctx.setTransform(sharp, 0, 0, sharp, 0, 0);
      isWhole = false;
      gap = Math.max(5, Math.min(10, Math.min(width, height) / 82));
      cols = Math.ceil(width / gap);
      const rows = Math.ceil(height / gap);
      const small = Object.assign(document.createElement('canvas'), { width: cols, height: rows }).getContext('2d', { willReadFrequently: true });
      small.imageSmoothingQuality = 'high';
      const scale = Math.min(cols / image.width, rows / image.height) * 0.84;
      const w = image.width * scale, h = image.height * scale;
      small.drawImage(image.image, image.left, image.top, image.width, image.height, (cols - w) / 2, (rows - h) / 2, w, h);
      const { data } = small.getImageData(0, 0, cols, rows);
      const style = getComputedStyle(canvas);
      look = { ink: stamp(style.color), orange: stamp(style.borderBottomColor), hole: style.borderTopColor };
      const onDark = Number(style.color.match(/[\d.]+/)[0]) > 128;
      dots = Array.from({ length: cols * rows }, (_, i) => {
        const [r, g, b, a] = data.subarray(i * 4, i * 4 + 4);
        const light = (0.3 * r + 0.59 * g + 0.11 * b) / 255;
        const orange = a > 110 && r - b > 70;
        const size = a < 110 ? 0 : orange ? 0.5 : onDark ? 0.16 + light * 0.62 : 0.54 - light * 0.44;
        // The empty holes fade out toward the form.
        const x = (i % cols + 0.5) * gap;
        return { x, y: (Math.floor(i / cols) + 0.5) * gap, fade: Math.min(1, x / (width * 0.18)), hole: i % cols % 2 === 0 && Math.floor(i / cols) % 2 === 0, from: before[i] ?? 0, to: Math.min(0.54, size), orange };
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
      const edge = REACH + gap;
      const cells = (from, to, most) => isWhole ? [Math.max(0, Math.floor((Math.min(from, to) - edge) / gap)), Math.min(most, Math.ceil((Math.max(from, to) + edge) / gap))] : [0, most];
      const [left, right] = cells(last.x, pointer.x, cols);
      const [top, bottom] = cells(last.y, pointer.y, dots.length / cols);
      isWhole = t === 1;
      ctx.save();
      ctx.beginPath();
      ctx.rect(left * gap, top * gap, (right - left) * gap, (bottom - top) * gap);
      ctx.clip();
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = look.hole;
      for (let row = top; row < bottom; row++) for (let col = left; col < right; col++) {
        const d = dots[row * cols + col];
        // The change runs over the picture from the lower left.
        const wait = (d.x / width + 1 - d.y / height) / 2 * 0.55;
        const size = t === 1 ? d.to : d.from + (d.to - d.from) * ease(Math.min(1, Math.max(0, (t - wait) / 0.45)));
        if (size < 0.09 && !d.hole) continue;
        let { x, y } = d;
        if (pointer.push > 0.01) {
          const dx = x - pointer.x, dy = y - pointer.y, far = Math.hypot(dx, dy);
          if (far < REACH && far > 0) {
            const move = (1 - far / REACH) ** 2 * 34 * pointer.push;
            x += dx / far * move;
            y += dy / far * move;
          }
        }
        const r = size * gap;
        if (size < 0.09) {
          ctx.globalAlpha = d.fade;
          ctx.fillRect(x - 1, y - 1, 2, 2);
          ctx.globalAlpha = 1;
        } else ctx.drawImage(d.orange ? look.orange : look.ink, x - r, y - r, r * 2, r * 2);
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
    dark.addEventListener('change', redo);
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
      removeEventListener('pointermove', follow);
      document.documentElement.removeEventListener('pointerleave', leave);
    };
  }, []);

  useEffect(() => { show.current(src); }, [src]);

  return <canvas ref={ref} className="halftone" aria-hidden="true" />;
}
