import { useEffect } from 'react';
import { Platform } from 'react-native';

// What a page works out while it scrolls. The worklets also run on the phone's drawing thread, away from the rest of the app.

export function mix(from, to, part) {
  'worklet';
  return from + (to - from) * part;
}

/** How far `at` is on its way from `start` to `end`: 0 before, 1 after. */
export function part(at, start, end) {
  'worklet';
  return Math.min(1, Math.max(0, (at - start) / (end - start)));
}

/** The same, starting and ending gently. */
export function soft(at, start, end) {
  'worklet';
  const p = part(at, start, end);
  return p * p * (3 - 2 * p);
}

/** The same, quick at first and then slowing for a long time into its place. */
export function settle(at, start, end) {
  'worklet';
  return (1 - 2 ** (-10 * part(at, start, end))) / (1 - 2 ** -10);
}

/** How much of the way to go in `seconds`, so that it looks the same on every screen. */
export function chase(seconds, speed) {
  'worklet';
  return 1 - Math.exp(-seconds * speed);
}

/**
 * A mouse wheel moves a page in jumps of 100 px, and all that follows the scrolling jumps with it. Here the wheel only says
 * where the page should go, and the page glides there. For a browser; a phone does this itself.
 */
export function useWheelGlide(scrollRef, still) {
  useEffect(() => {
    if (Platform.OS !== 'web' || still) return;
    const box = scrollRef.current?.getScrollableNode?.();
    if (!box) return;
    let goal = null;
    let at = 0;
    let last = 0;
    const step = now => {
      if (goal === null) return;
      const seconds = Math.min(0.034, Math.max(0.001, (now - last) / 1000));
      last = now;
      at += (goal - at) * chase(seconds, 7.5);
      if (Math.abs(goal - at) < 0.35) at = goal;
      box.scrollTop = at;
      if (at === goal) goal = null;
      else requestAnimationFrame(step);
    };
    const onWheel = event => {
      if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();
      const click = event.wheelDeltaY && event.wheelDeltaY % 120 === 0;
      const by = click ? -event.wheelDeltaY / 1.2 : event.deltaY * (event.deltaMode === 1 ? 34 : event.deltaMode === 2 ? box.clientHeight : 1);
      const resting = goal === null;
      if (resting) {
        goal = at = box.scrollTop;
        last = performance.now() - 16;
      }
      goal = Math.min(box.scrollHeight - box.clientHeight, Math.max(0, goal + by));
      if (resting) requestAnimationFrame(step);
    };
    const stop = () => {
      goal = null;
    };
    const stops = ['pointerdown', 'keydown', 'touchstart'];
    box.addEventListener('wheel', onWheel, { passive: false });
    stops.forEach(name => box.addEventListener(name, stop, { passive: true }));
    return () => {
      stop();
      box.removeEventListener('wheel', onWheel);
      stops.forEach(name => box.removeEventListener(name, stop));
    };
  }, [scrollRef, still]);
}
