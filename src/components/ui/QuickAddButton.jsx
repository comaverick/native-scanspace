import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withSequence, withTiming } from 'react-native-reanimated';
import { Icon } from '@/components/ui/Icon';
import { Motion, Radii } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const EASE_OUT = Easing.bezier(0.22, 1, 0.36, 1);

/**
 * Native iOS circular quick-add button with tinted accent or frosted floating style
 * and crisp ease-out confirmation feedback.
 */
export function QuickAddButton({
  onPress,
  disabled,
  accessibilityLabel = 'Add to cart',
  size = 32,
  variant = 'surface'
}) {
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

  const idleBg = variant === 'floating' ? isDark ? 'rgba(28, 28, 30, 0.90)' : 'rgba(255, 255, 255, 0.94)' : colors.accentSoft;
  const idleIcon = colors.accent;

  return <AnimatedPressable disabled={disabled} onPress={handlePress} accessibilityRole="button" accessibilityLabel={disabled ? 'Out of stock' : accessibilityLabel} hitSlop={8} style={[styles.btn, animStyle, {
    width: size,
    height: size,
    borderRadius: Radii.pill,
    backgroundColor: disabled ? colors.fill : added ? colors.success : idleBg
  }, variant === 'floating' && !added && !isDark && styles.floatingShadow]}>
      <Icon sf={disabled ? 'minus' : added ? 'checkmark' : 'plus'} ion={disabled ? 'remove' : added ? 'checkmark' : 'add'} size={15} weight="bold" color={disabled ? colors.tertiary : added ? '#ffffff' : idleIcon} />
    </AnimatedPressable>;
}

const styles = StyleSheet.create({
  btn: {
    alignItems: 'center',
    justifyContent: 'center'
  },
  floatingShadow: {
    shadowColor: '#000',
    shadowOpacity: 0.10,
    shadowRadius: 6,
    shadowOffset: {
      width: 0,
      height: 2
    },
    elevation: 2
  }
});
