import React from 'react';
import { Pressable } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { Motion } from '@/constants/theme';
import { haptics } from '@/lib/haptics';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const EASE_OUT = Easing.bezier(0.22, 1, 0.36, 1);

/**
 * Calm ease-out press feedback: subtle scale down without overshoot bounce. `ground` is its colour, which changes softly.
 */
export function PressableScale({
  children,
  style,
  scaleTo = 0.98,
  dimTo = 0.9,
  ground,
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
  const groundStyle = useAnimatedStyle(() => ground ? { backgroundColor: withTiming(ground, { duration: Motion.normal }) } : {});
  return <AnimatedPressable {...rest} disabled={disabled} onPressIn={event => {
    scale.set(withTiming(scaleTo, {
      duration: Motion.fast,
      easing: EASE_OUT
    }));
    opacity.set(withTiming(dimTo, {
      duration: Motion.fast,
      easing: EASE_OUT
    }));
    onPressIn?.(event);
  }} onPressOut={event => {
    scale.set(withTiming(1, {
      duration: Motion.normal,
      easing: EASE_OUT
    }));
    opacity.set(withTiming(1, {
      duration: Motion.normal,
      easing: EASE_OUT
    }));
    onPressOut?.(event);
  }} onPress={event => {
    if (haptic) haptics.tap();
    onPress?.(event);
  }} style={[style, groundStyle, animatedStyle, disabled && {
    opacity: 0.45
  }]}>
      {children}
    </AnimatedPressable>;
}
