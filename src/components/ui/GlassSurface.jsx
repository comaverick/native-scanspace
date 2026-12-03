import React from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from 'expo-glass-effect';
import { useShopTheme } from '@/hooks/use-shop-theme';

let glassSupported = false;
try {
  glassSupported = Platform.OS === 'ios' && isLiquidGlassAvailable() && isGlassEffectAPIAvailable();
} catch {
  glassSupported = false;
}

export const hasLiquidGlass = glassSupported;

/**
 * Liquid Glass surface on iOS 26+, with a translucent material fallback elsewhere.
 * Never animate `opacity` on this view or its parents (Apple guidance); toggle instead.
 */
export function GlassSurface({
  children,
  style,
  interactive = false,
  tintColor,
  glassStyle = 'regular',
  colorScheme,
  fallbackColor,
  ...rest
}) {
  const {
    colors,
    scheme
  } = useShopTheme();
  if (glassSupported) {
    return <GlassView {...rest} glassEffectStyle={glassStyle} isInteractive={interactive} tintColor={tintColor} colorScheme={colorScheme || scheme} style={[styles.base, style]}>
        {children}
      </GlassView>;
  }
  return <View {...rest} style={[styles.base, {
    backgroundColor: fallbackColor || colors.glass,
    borderColor: colors.glassBorder,
    borderWidth: StyleSheet.hairlineWidth
  }, styles.fallbackShadow, style]}>
      {children}
    </View>;
}

const styles = StyleSheet.create({
  base: {
    overflow: 'hidden',
    borderCurve: 'continuous'
  },
  fallbackShadow: Platform.select({
    ios: {
      shadowColor: '#000',
      shadowOpacity: 0.12,
      shadowRadius: 16,
      shadowOffset: {
        width: 0,
        height: 6
      }
    },
    android: {
      elevation: 6
    },
    default: {}
  })
});
