import React, { useEffect, useState } from 'react';
import { StyleSheet } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { Motion, ShopColors } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';

// Everything here moves by transform and opacity alone, and stands still when the device asks for less motion.
export const EASE_OUT = Easing.bezier(0.22, 1, 0.36, 1);

/** Comes up into its place, once. `across` brings it in from the side instead, and `grow` is the size it starts at. */
export function Rise({ by = 10, across = 0, grow = 1, delay = 0, duration = Motion.slow, still = false, style, children }) {
  const there = useSharedValue(still ? 1 : 0);
  useEffect(() => {
    there.set(withDelay(delay, withTiming(1, { duration, easing: EASE_OUT })));
  }, [there, delay, duration]);
  const move = useAnimatedStyle(() => ({ opacity: there.get(), transform: [{ translateX: (1 - there.get()) * across }, { translateY: (1 - there.get()) * by }, { scale: grow + (1 - grow) * there.get() }] }));
  return <Animated.View style={[style, move]}>{children}</Animated.View>;
}

/** The dark over a picture that has just opened, going away as if a lamp went on over it. */
export function LightsOn() {
  const { isDark } = useShopTheme();
  const off = useSharedValue(1);
  useEffect(() => {
    off.set(withTiming(0, { duration: 900, easing: Easing.inOut(Easing.quad) }));
  }, [off]);
  const fade = useAnimatedStyle(() => ({ opacity: off.get() * 0.85 }));
  return isDark ? <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.dark, fade]} /> : null;
}

/** What changes in place: the new one rolls in from below, and a smaller number from above. What stands there first does not move. */
export function Swap({ id, by = 8, style, children }) {
  const [now, setNow] = useState({ id, from: 0 });
  if (now.id !== id) setNow({ id, from: typeof id === 'number' && id < now.id ? -by : by });
  return <Rise key={id} by={now.from} duration={Motion.normal} still={now.from === 0} style={style}>{children}</Rise>;
}

/** A mark that slides along a row to `to`, its place from the left. What it lies under can differ in `width`. */
export function Slide({ to, width, style }) {
  const move = useAnimatedStyle(() => {
    const timing = { duration: Motion.slow, easing: EASE_OUT };
    return { transform: [{ translateX: withTiming(to, timing) }], ...(width ? { width: withTiming(width, timing) } : {}) };
  });
  return <Animated.View pointerEvents="none" style={[style, move]} />;
}

const styles = StyleSheet.create({ dark: { backgroundColor: ShopColors.dark.background } });
