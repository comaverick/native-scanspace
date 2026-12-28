import React, { useEffect, useRef, useState } from 'react';
import { Image, Platform, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedReaction, useAnimatedStyle, useDerivedValue, useFrameCallback, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { chase, mix, part, settle, soft } from '@/lib/scroll';

const SHADOW = require('@/assets/store/bench/shadow.webp');
const GROUND = { dark: require('@/assets/store/bench/ground.webp'), light: require('@/assets/store/bench/ground-day.webp') };
const FADE = { dark: require('@/assets/store/bench/fade.webp'), light: require('@/assets/store/bench/fade-day.webp') };
// all of the dark, with the lamp's light left out in the middle: 512 px, and quite dark from 86 px on
const LAMP = require('@/assets/store/bench/lamp.webp');
const LAMP_SIZE = 512;
const LAMP_LIGHT = 86;
// by day the sun comes through a window, past a branch
const WINDOW = require('@/assets/store/bench/window-day.webp');
const BRANCH = require('@/assets/store/bench/branch-day.webp');

// Each thing on the bench: its middle, its size and how it lies, on a phone 390 wide and on a wide window's right half
// (640 x 596), and how near it is, from 0 at the back to 1 in front.
const THINGS = [
  { name: 'paint', photo: require('@/assets/store/product-paint.webp'), phone: [94, 224, 214, 0], wide: [172, 268, 292, 0], near: 0 },
  { name: 'drill', photo: require('@/assets/store/product-drill.webp'), phone: [262, 192, 296, 0], wide: [396, 214, 420, 0], near: 0.35 },
  { name: 'screws', photo: require('@/assets/store/product-fasteners.webp'), phone: [306, 326, 168, 2], wide: [522, 412, 268, 2], near: 0.75 },
  { name: 'hammer', photo: require('@/assets/store/product-hammer.webp'), phone: [116, 340, 200, -34], wide: [176, 452, 290, -34], near: 1, flat: true }
];
// where the lamp shines while the page scrolls: on the drill, the screws, the hammer
const SPOTS = { phone: [[262, 170], [296, 312], [112, 318]], wide: [[410, 190], [520, 400], [180, 400]] };

/** How long the opening takes, in ms. */
export const OPENING = 2000;

/** Where the bench stands in a window, `top` below its upper edge. */
export function placeBench(width, height, wide, top) {
  const k = wide ? Math.min(1, height / 860, (width - 64) / 1120) : Math.min(width / 390, height * 0.47 / 392);
  const end = top + (wide ? 596 : 392) * k;
  return { k, top, end, left: wide ? width / 2 + Math.min(560, width / 2 - 32) - 640 * k : (width - 390 * k) / 2, height: end + (wide ? 24 : 56) };
}

/**
 * The shop's tools on a dark bench under one lamp, or in the light look by a window. `opened` runs from 0 to OPENING once: the
 * tools come to rest and the light comes on. With the scrolling the light moves on, the lamp or the branch swings, and near
 * things pass quicker than far ones. In a browser the light follows the mouse, the sun only a little. All of it is moved, turned or faded, so nothing is laid out or drawn anew.
 */
export function Bench({ width, wide, place, scroll, opened, calm, onReady }) {
  const { k, left, top, height } = place;
  const { scheme, isDark, colors } = useShopTheme();
  const here = useRef(null);
  const loaded = useRef(0);
  const [awake, setAwake] = useState(false);
  const running = useSharedValue(false);
  const mouse = useSharedValue(null);
  const was = useSharedValue(0);
  // how far the page has gone, up to where the bench is out of sight: from there on nothing here is worked out again
  const gone = useDerivedValue(() => Math.min(height, Math.max(0, scroll.get())));

  const at = ([x, y]) => [left + x * k, top + y * k];
  const spots = SPOTS[wide ? 'wide' : 'phone'].map(at);
  const light = useSharedValue({ x: spots[0][0], y: spots[0][1], swing: 0.62, push: 0, lookX: 0, lookY: 0 });

  // One step of the lamp and of the view. It hangs on a cord: it swings when the page moves and comes to rest by itself.
  const clockwork = useFrameCallback(({ timeSincePreviousFrame }) => {
    if (!opened.get()) return;
    const seconds = Math.min(0.034, Math.max(0.001, (timeSincePreviousFrame ?? 16) / 1000));
    const s = gone.get();
    const speed = Math.min(2600, Math.max(-2600, (s - was.get()) / seconds));
    was.set(s);
    const way = Math.min(1.999, 2 * part(s, 0, height * 0.62));
    const from = spots[Math.floor(way)];
    const to = spots[Math.floor(way) + 1];
    const along = soft(way % 1, 0, 1);
    const m = mouse.get();
    const own = m ? (isDark ? 1 : 0.25) * (1 - part(s, 0, height * 0.3)) : 0;
    const toX = mix(mix(from[0], to[0], along), m ? m[0] : 0, own);
    const toY = mix(mix(from[1], to[1], along), m ? m[1] : 0, own);
    const viewX = m ? m[0] / width - 0.5 : 0;
    const viewY = m ? m[1] / height - 0.5 : 0;
    let { x, y, swing, push, lookX, lookY } = light.get();
    for (let i = 0; i < 2; i++) {
      push += (-9.5 * swing - 1.15 * push + speed * 0.0016) * seconds / 2;
      swing += push * seconds / 2;
    }
    x += (toX - x) * chase(seconds, 5);
    y += (toY - y) * chase(seconds, 5);
    lookX += (viewX - lookX) * chase(seconds, 4);
    lookY += (viewY - lookY) * chase(seconds, 4);
    light.set({ x, y, swing, push, lookX, lookY });
    const moves = Math.abs(swing) + Math.abs(push) > 0.004 || Math.abs(toX - x) + Math.abs(toY - y) > 0.3 || Math.abs(viewX - lookX) + Math.abs(viewY - lookY) > 0.002;
    if (!moves || scroll.get() > height + 60) {
      running.set(false);
      scheduleOnRN(setAwake, false);
    }
  }, false);
  useEffect(() => clockwork.setActive(awake), [clockwork, awake]);

  // It works only while something moves, so that a page at rest costs nothing.
  useAnimatedReaction(() => [scroll.get() > height + 60 ? -1 : scroll.get(), mouse.get(), width, height], (now, before) => {
    if (calm || running.get() || now[0] < 0 || before && now.every((value, i) => value === before[i])) return;
    running.set(true);
    scheduleOnRN(setAwake, true);
  });

  useEffect(() => {
    if (Platform.OS !== 'web' || calm) return;
    const follow = event => {
      const box = here.current?.getBoundingClientRect();
      if (!box?.width || event.pointerType !== 'mouse') return;
      const inside = event.clientY < box.bottom && box.top > -box.height * 0.6;
      const x = event.clientX - box.left;
      mouse.set(inside ? [Math.min(left + 760 * k, Math.max(left - 250 * k, x)), event.clientY - box.top] : null);
    };
    const leave = () => mouse.set(null);
    window.addEventListener('pointermove', follow, { passive: true });
    document.documentElement.addEventListener('pointerleave', leave);
    return () => {
      window.removeEventListener('pointermove', follow);
      document.documentElement.removeEventListener('pointerleave', leave);
    };
  }, [calm, left, k, mouse]);

  const reach = (wide ? 459 : 291) * k / LAMP_LIGHT;
  const swingBy = (wide ? 225 : 150) * k;
  const lamp = useAnimatedStyle(() => {
    const { x, y, swing } = light.get();
    return { transform: [{ translateX: x + swing * swingBy }, { translateY: y - Math.abs(swing) * 26 * k }, { scale: reach }] };
  });
  const sun = useAnimatedStyle(() => {
    const { x, y } = light.get();
    return { transform: [{ translateX: x }, { translateY: y }] };
  });
  const branch = useAnimatedStyle(() => {
    const { x, y, swing } = light.get();
    return { transform: [{ translateX: x }, { translateY: y }, { rotate: `${swing * 9}deg` }] };
  });
  // the light still off, and then the bench going into the page's own colour as it leaves
  const veil = useAnimatedStyle(() => {
    const off = 0.96 * (1 - soft(opened.get(), 150, 1950));
    const leaving = 0.7 * soft(gone.get(), isDark ? 0 : height * 0.3, height * 0.91);
    return { opacity: calm ? 0 : 1 - (1 - off) * (1 - leaving) };
  });
  const ground = useAnimatedStyle(() => ({ transform: [{ translateY: calm ? 0 : gone.get() * 0.5 }] }));

  const [lightX, lightY] = at(wide ? [350, 280] : [226, 190]);
  const [groundX, groundY] = wide ? [520 * k, 400 * k] : [300 * k, 260 * k];
  const seen = { height, gone, opened, light, calm, strength: isDark ? 1 : 0.8 };
  const pane = (wide ? 1500 : 1000) * k;
  const twig = (wide ? 560 : 350) * k;
  const things = THINGS.map((thing, i) => {
    const [x, y, size, lie] = thing[wide ? 'wide' : 'phone'];
    const [cx, cy] = at([x, y]);
    return { ...thing, cx, cy, size: size * k, lie, order: i };
  });
  const onLoad = () => {
    loaded.current += 1;
    if (loaded.current === THINGS.length) onReady();
  };

  return <View ref={here} pointerEvents="none" accessible accessibilityRole="image" accessibilityLabel="A cordless drill, a hammer, a box of screws and cans of paint on a workbench" style={[styles.scene, { height }]}>
      <Animated.Image source={GROUND[scheme]} fadeDuration={0} resizeMode="stretch" style={[styles.thing, { left: lightX - groundX, top: lightY - groundY, width: groundX * 2, height: groundY * 2 }, ground]} />
      {isDark ? null : <>
          <Animated.Image source={WINDOW} fadeDuration={0} style={[styles.thing, { left: -pane / 2, top: -pane / 2, width: pane, height: pane }, sun]} />
          <Animated.Image source={BRANCH} fadeDuration={0} style={[styles.branch, { left: -twig * 0.95, top: -twig * 0.75, width: twig, height: twig }, branch]} />
        </>}
      {things.map(thing => <Shadow key={thing.name} {...thing} {...seen} />)}
      {things.map(thing => <Thing key={thing.name} {...thing} {...seen} onLoad={onLoad} />)}
      {isDark && !calm ? <Animated.Image source={LAMP} fadeDuration={0} style={[styles.lamp, lamp]} /> : null}
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }, veil]} />
      <Image source={FADE[scheme]} fadeDuration={0} resizeMode="stretch" style={[styles.fade, !isDark && styles.fadeDay]} />
    </View>;
}

/** Where a thing has gone, for how near it is, with the page and the view. */
function shift(near, gone, light, calm) {
  'worklet';
  if (calm) return [0, 0];
  return [-light.lookX * mix(6, 40, near), gone * mix(0.56, -0.16, near) - light.lookY * mix(4, 22, near)];
}

function Thing({ photo, cx, cy, size, lie, near, order, height, gone, opened, light, calm, onLoad }) {
  const move = useAnimatedStyle(() => {
    const now = light.get();
    const [x, y] = shift(near, gone.get(), now, calm);
    const there = settle(opened.get(), order * 90, order * 90 + 1500);
    const grow = calm ? 1 : 1 + part(gone.get(), 0, height) * mix(-0.08, 0.16, near);
    return {
      opacity: there,
      transform: [{ translateX: x }, { translateY: y + (1 - there) * (50 + near * 110) }, { rotate: `${lie + (calm ? 0 : now.swing * 1.2 * near)}deg` }, { scale: grow * mix(1.12, 1, there) }]
    };
  });
  return <Animated.Image source={photo} fadeDuration={0} onLoad={onLoad} resizeMode="contain" style={[styles.thing, { left: cx - size / 2, top: cy - size / 2, width: size, height: size }, move]} />;
}

/** It falls away from the lamp. */
function Shadow({ cx, cy, size, flat, near, order, gone, opened, light, calm, strength }) {
  const move = useAnimatedStyle(() => {
    const now = light.get();
    const [x, y] = shift(near, gone.get(), now, calm);
    return { opacity: strength * settle(opened.get(), order * 90, order * 90 + 1500), transform: [{ translateX: x + (calm ? 0 : (cx - now.x) * 0.07) }, { translateY: y }] };
  });
  const wide = size * 0.86;
  return <Animated.Image source={SHADOW} fadeDuration={0} resizeMode="stretch" style={[styles.thing, { left: cx - wide / 2, top: cy + size * (flat ? 0.08 : 0.36), width: wide, height: wide * 0.2 }, move]} />;
}

const styles = StyleSheet.create({
  scene: { position: 'absolute', left: 0, right: 0, top: 0, overflow: 'hidden' },
  thing: { position: 'absolute' },
  lamp: { position: 'absolute', left: -LAMP_SIZE / 2, top: -LAMP_SIZE / 2, width: LAMP_SIZE, height: LAMP_SIZE },
  branch: { position: 'absolute', transformOrigin: '0% 0%' },
  fade: { position: 'absolute', left: 0, right: 0, bottom: -1, width: '100%', height: '34%' },
  fadeDay: { height: '10%' }
});
