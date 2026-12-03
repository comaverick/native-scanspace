import React from 'react';
import { Platform } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { SymbolView } from 'expo-symbols';
import { useShopTheme } from '@/hooks/use-shop-theme';

const CATEGORY_ICON_MAP = {
  Tools: { md: 'hammer', sf: 'hammer' },
  'Hand Tools': { md: 'hammer', sf: 'hammer' },
  'Power Tools': { md: 'hammer-wrench', sf: 'wrench.and.screwdriver' },
  Paint: { md: 'format-paint', sf: 'paintbrush.pointed' },
  Flooring: { md: 'floor-plan', sf: 'square.grid.3x3' },
  Electrical: { md: 'lightning-bolt', sf: 'bolt' },
  Plumbing: { md: 'water', sf: 'drop' },
  Hardware: { md: 'wrench', sf: 'wrench' },
  Fasteners: { md: 'screw-flat-top', sf: 'gearshape' },
  Safety: { md: 'hard-hat', sf: 'checkmark.shield' }
};

/**
 * Calm, monochrome SF Symbol category glyph (with MaterialCommunityIcons fallback).
 * Avoids noisy colorful Settings-style square badges.
 */
export function CategoryIcon({
  category,
  size = 22,
  color
}) {
  const {
    colors
  } = useShopTheme();
  const meta = (category && CATEGORY_ICON_MAP[category]) || {
    md: 'view-grid-outline',
    sf: 'square.grid.2x2'
  };
  const tint = color || colors.ink;
  if (Platform.OS === 'ios') {
    return <SymbolView name={meta.sf} size={size} tintColor={tint} weight="regular" resizeMode="scaleAspectFit" style={{
      width: size,
      height: size
    }} fallback={<MaterialCommunityIcons name={meta.md} size={size} color={tint} />} />;
  }
  return <MaterialCommunityIcons name={meta.md} size={size} color={tint} />;
}
