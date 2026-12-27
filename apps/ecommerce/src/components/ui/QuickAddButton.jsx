import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withSequence, withTiming } from 'react-native-reanimated';
import { Icon } from '@/components/ui/Icon';
import { Motion, Radii } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const EASE_OUT = Easing.bezier(0.22, 1, 0.36, 1);

/** Adds one to the bag with one tap, and answers with a green tick. */
export function QuickAddButton({ onPress, disabled, accessibilityLabel = 'Add to bag', size = 44 }) {
  const {
    colors,
    isDark
  } = useShopTheme();
  const [added, setAdded] = useState(false);
  const timerRef = useRef(null);
  const scale = useSharedValue(1);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const animStyle = useAnimatedStyle(() => ({
    transform: [{
      scale: scale.get()
    }]
  }));

  function handlePress() {
    if (disabled) return;
    haptics.tap();
    scale.set(withSequence(withTiming(0.92, {
      duration: 90,
      easing: EASE_OUT
    }), withTiming(1, {
      duration: Motion.normal,
      easing: EASE_OUT
    })));
    setAdded(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setAdded(false), 1100);
    onPress?.();
  }

  const back = disabled ? colors.fill : added ? colors.success : colors.accent;
  const ink = disabled ? colors.tertiary : added && isDark ? colors.background : colors.onAccent;

  return <AnimatedPressable disabled={disabled} onPress={handlePress} accessibilityRole="button" accessibilityLabel={disabled ? 'Out of stock' : accessibilityLabel} style={[styles.btn, animStyle, { width: size, height: size, backgroundColor: back }]}>
      <Icon sf={disabled ? 'minus' : added ? 'checkmark' : 'plus'} ion={disabled ? 'remove' : added ? 'checkmark' : 'add'} size={20} strokeWidth={2} color={ink} />
    </AnimatedPressable>;
}

const styles = StyleSheet.create({
  btn: { borderRadius: Radii.pill, alignItems: 'center', justifyContent: 'center' }
});
