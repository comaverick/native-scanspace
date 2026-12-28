import React, { createContext, useContext } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, useAnimatedReaction, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { ShopColors } from '@/constants/theme';
import { part, settle } from '@/lib/scroll';

// What comes up the page takes its place in its own time, however fast the page was scrolled. Each `Arrive` has a clock that
// starts once, when its top has come into the window; the pieces inside read it, one a little after the other.
const LAST = 2200;
const APART = 95;
const Clock = createContext(null);

/** The page an Arrive stands on: `scroll`, the window's `height`, `top` where the page's sections begin, and `open` once they may start. */
export const ArrivePage = createContext(null);

export function Arrive({ style, children }) {
  const { scroll, height, top, open, calm } = useContext(ArrivePage);
  const y = useSharedValue(-1);
  const clock = useSharedValue(calm ? LAST : 0);
  useAnimatedReaction(() => open.get() && y.get() >= 0 && scroll.get() + height > top.get() + y.get() + 16, here => {
    if (here && clock.get() === 0) clock.set(withTiming(LAST, { duration: LAST, easing: Easing.linear }));
  });
  return <View onLayout={event => y.set(event.nativeEvent.layout.y)} style={style}><Clock value={clock}>{children}</Clock></View>;
}

/** Comes up and in. */
export function Piece({ order = 0, style, children }) {
  const clock = useContext(Clock);
  const wait = order * APART;
  const move = useAnimatedStyle(() => ({ opacity: part(clock.get(), wait, wait + 700), transform: [{ translateY: (1 - settle(clock.get(), wait, wait + 1100)) * 72 }] }));
  return <Animated.View style={[style, move]}>{children}</Animated.View>;
}

/** A picture that draws back into its frame while the light goes on over it. */
export function Lit({ order = 0, children }) {
  const clock = useContext(Clock);
  const wait = order * APART;
  const move = useAnimatedStyle(() => {
    const there = settle(clock.get(), wait, wait + 1100);
    return { transform: [{ translateY: (1 - there) * 14 }, { scale: 1.28 - 0.28 * there }] };
  });
  const shade = useAnimatedStyle(() => ({ opacity: 0.9 * (1 - part(clock.get(), wait, wait + 1500)) }));
  return <>
      <Animated.View style={[styles.fill, move]}>{children}</Animated.View>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.shade, shade]} />
    </>;
}

/** A small picture that slides and turns into its corner. */
export function Turn({ order = 0, style, children }) {
  const clock = useContext(Clock);
  const wait = order * APART;
  const move = useAnimatedStyle(() => {
    const away = 1 - settle(clock.get(), wait, wait + 1100);
    return { transform: [{ translateX: away * 46 }, { translateY: away * 40 }, { rotate: `${away * 10}deg` }] };
  });
  return <Animated.View style={[style, move]}>{children}</Animated.View>;
}

/** A colour that fills its frame, `height` high, from the bottom. */
export function Fill({ order = 0, color, height }) {
  const clock = useContext(Clock);
  const wait = order * APART;
  const move = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - settle(clock.get(), wait, wait + 1100)) * (height + 1) }] }));
  return <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: color }, move]} />;
}

/** Fades in, in place. */
export function Appear({ order = 0, wait = order * APART, style, children }) {
  const clock = useContext(Clock);
  const move = useAnimatedStyle(() => ({ opacity: part(clock.get(), wait, wait + 800) }));
  return <Animated.View style={[style, move]}>{children}</Animated.View>;
}

/** One line of a heading that rises out of a slit. `clock` runs in ms; without it, that of the Arrive around it. */
export function RisingLine({ clock, wait = 0, style, children, ...rest }) {
  const around = useContext(Clock);
  const time = clock || around;
  const deep = StyleSheet.flatten(style).lineHeight + 8;
  const move = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - settle(time.get(), wait, wait + 1100)) * deep }] }));
  return <View style={styles.slit}><Animated.View style={move}><Text style={[style, styles.line]} {...rest}>{children}</Text></Animated.View></View>;
}

const styles = StyleSheet.create({
  fill: { width: '100%', height: '100%' },
  shade: { backgroundColor: ShopColors.dark.background },
  // (the tails of p and y hang below the line, so the slit is a little deeper)
  slit: { overflow: 'hidden', marginBottom: -5 },
  line: { paddingBottom: 5 }
});
