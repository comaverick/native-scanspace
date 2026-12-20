import React from 'react';
import { Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SymbolView } from 'expo-symbols';
import { useShopTheme } from '@/hooks/use-shop-theme';

const CATEGORY_META = {
  Tools: {
    sf: 'hammer.fill',
    ion: 'hammer-outline',
    light: '#475569',
    lightBg: 'rgba(71, 85, 105, 0.10)',
    dark: '#CBD5E1',
    darkBg: 'rgba(203, 213, 225, 0.14)'
  },
  'Hand Tools': {
    sf: 'hammer.fill',
    ion: 'hammer-outline',
    light: '#475569',
    lightBg: 'rgba(71, 85, 105, 0.10)',
    dark: '#CBD5E1',
    darkBg: 'rgba(203, 213, 225, 0.14)'
  },
  'Power Tools': {
    sf: 'wrench.and.screwdriver.fill',
    ion: 'construct-outline',
    light: '#C2410C',
    lightBg: 'rgba(194, 65, 12, 0.10)',
    dark: '#FF8A4C',
    darkBg: 'rgba(255, 138, 76, 0.16)'
  },
  Paint: {
    sf: 'paintbrush.pointed.fill',
    ion: 'color-palette-outline',
    light: '#B45309',
    lightBg: 'rgba(180, 83, 9, 0.10)',
    dark: '#FBBF24',
    darkBg: 'rgba(251, 191, 36, 0.15)'
  },
  Flooring: {
    sf: 'square.grid.2x2.fill',
    ion: 'grid-outline',
    light: '#854D0E',
    lightBg: 'rgba(133, 77, 14, 0.10)',
    dark: '#EAB308',
    darkBg: 'rgba(234, 179, 8, 0.14)'
  },
  Electrical: {
    sf: 'bolt.fill',
    ion: 'flash-outline',
    light: '#D97706',
    lightBg: 'rgba(217, 119, 6, 0.10)',
    dark: '#FCD34D',
    darkBg: 'rgba(252, 211, 77, 0.15)'
  },
  Plumbing: {
    sf: 'drop.fill',
    ion: 'water-outline',
    light: '#0284C7',
    lightBg: 'rgba(2, 132, 199, 0.10)',
    dark: '#38BDF8',
    darkBg: 'rgba(56, 189, 248, 0.16)'
  },
  Hardware: {
    sf: 'shippingbox.fill',
    ion: 'cube-outline',
    light: '#52525B',
    lightBg: 'rgba(82, 82, 91, 0.10)',
    dark: '#D4D4D8',
    darkBg: 'rgba(212, 212, 216, 0.14)'
  },
  Fasteners: {
    sf: 'wrench.adjustable.fill',
    ion: 'build-outline',
    light: '#4B5563',
    lightBg: 'rgba(75, 85, 99, 0.10)',
    dark: '#D1D5DB',
    darkBg: 'rgba(209, 213, 219, 0.14)'
  },
  Safety: {
    sf: 'checkmark.shield.fill',
    ion: 'shield-checkmark-outline',
    light: '#15803D',
    lightBg: 'rgba(21, 128, 61, 0.10)',
    dark: '#4ADE80',
    darkBg: 'rgba(74, 222, 128, 0.15)'
  }
};

const FALLBACK_META = {
  sf: 'square.grid.2x2.fill',
  ion: 'grid-outline',
  light: '#52525B',
  lightBg: 'rgba(82, 82, 91, 0.10)',
  dark: '#D4D4D8',
  darkBg: 'rgba(212, 212, 216, 0.14)'
};

export function getCategoryTint(category, isDark) {
  const meta = (category && CATEGORY_META[category]) || FALLBACK_META;
  return {
    color: isDark ? meta.dark : meta.light,
    background: isDark ? meta.darkBg : meta.lightBg
  };
}

/**
 * Native Apple hierarchical SF Symbol category glyph on iOS,
 * paired with crisp Apple-style rounded Ionicons elsewhere.
 */
export function CategoryIcon({
  category,
  size = 22,
  color,
  tinted = false
}) {
  const {
    colors,
    isDark
  } = useShopTheme();
  const meta = (category && CATEGORY_META[category]) || FALLBACK_META;
  const tint = color || (tinted ? isDark ? meta.dark : meta.light : colors.ink);

  if (Platform.OS === 'ios') {
    return <SymbolView name={meta.sf} size={size} tintColor={tint} weight="medium" type="hierarchical" resizeMode="scaleAspectFit" style={{
      width: size,
      height: size
    }} fallback={<Ionicons name={meta.ion} size={size} color={tint} />} />;
  }
  return <Ionicons name={meta.ion} size={size} color={tint} />;
}
