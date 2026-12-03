import React from 'react';
import { Pressable } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { haptics } from '@/lib/haptics';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

const PRESS_IN = { damping: 22, stiffness: 420, mass: 0.6 };
const PRESS_OUT = { damping: 14, stiffness: 260, mass: 0.7 };

/**
 * iOS-style spring press feedback: content scales down slightly and dims while pressed,
 * then springs back. Use for cards, tiles and custom buttons.
 */
export function PressableScale({
  children,
  style,
  scaleTo = 0.97,
  dimTo = 0.85,
  haptic = false,
  onPressIn,
  onPressOut,
  onPress,
  disabled,
  ...rest
}) {
  const scale = useSharedValue(1);
  const opacity = useSharedValue(1);
  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{
      scale: scale.get()
    }],
    opacity: opacity.get()
  }));
  return <AnimatedPressable {...rest} disabled={disabled} onPressIn={event => {
    scale.set(withSpring(scaleTo, PRESS_IN));
    opacity.set(withTiming(dimTo, {
      duration: 90
    }));
    onPressIn?.(event);
  }} onPressOut={event => {
    scale.set(withSpring(1, PRESS_OUT));
    opacity.set(withTiming(1, {
      duration: 180
    }));
    onPressOut?.(event);
  }} onPress={event => {
    if (haptic) haptics.tap();
    onPress?.(event);
  }} style={[style, animatedStyle, disabled && {
    opacity: 0.45
  }]}>
      {children}
    </AnimatedPressable>;
}
