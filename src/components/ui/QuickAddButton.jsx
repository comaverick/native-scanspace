import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withSpring } from 'react-native-reanimated';
import { Icon } from '@/components/ui/Icon';
import { Radii } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/**
 * Minimal circular "+" quick-add button with spring bounce and checkmark feedback.
 * Defaults to a clean translucent surface style that sits gracefully on product imagery.
 */
export function QuickAddButton({
  onPress,
  disabled,
  accessibilityLabel = 'Add to cart',
  size = 34,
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
    scale.set(withSequence(withSpring(0.84, {
      damping: 18,
      stiffness: 450
    }), withSpring(1.08, {
      damping: 12,
      stiffness: 320
    }), withSpring(1, {
      damping: 16,
      stiffness: 280
    })));
    setAdded(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setAdded(false), 1100);
    onPress?.();
  }

  const idleBg = variant === 'floating' ? isDark ? 'rgba(20, 20, 22, 0.84)' : 'rgba(255, 255, 255, 0.92)' : colors.fill;
  const idleIcon = variant === 'floating' ? isDark ? '#ffffff' : '#1d1d1f' : colors.ink;

  return <AnimatedPressable disabled={disabled} onPress={handlePress} accessibilityRole="button" accessibilityLabel={disabled ? 'Out of stock' : accessibilityLabel} hitSlop={8} style={[styles.btn, animStyle, {
    width: size,
    height: size,
    borderRadius: Radii.pill,
    backgroundColor: disabled ? colors.fill : added ? colors.success : idleBg
  }, variant === 'floating' && !added && styles.floatingShadow]}>
      <Icon sf={disabled ? 'minus' : added ? 'checkmark' : 'plus'} ion={disabled ? 'remove' : added ? 'checkmark' : 'add'} size={15} weight="semibold" color={disabled ? colors.tertiary : added ? '#ffffff' : idleIcon} />
    </AnimatedPressable>;
}

const styles = StyleSheet.create({
  btn: {
    alignItems: 'center',
    justifyContent: 'center'
  },
  floatingShadow: {
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 6,
    shadowOffset: {
      width: 0,
      height: 2
    },
    elevation: 3
  }
});
