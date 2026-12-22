import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Polygon, Rect } from 'react-native-svg';
import { Fonts } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';

const CARDINAL_RAYS = [
  '69.32,43.43 81.39,40.73 92.50,50.00 81.39,59.27 69.32,56.57',
  '56.57,69.32 59.27,81.39 50.00,92.50 40.73,81.39 43.43,69.32',
  '30.68,56.57 18.61,59.27 7.50,50.00 18.61,40.73 30.68,43.43',
  '43.43,30.68 40.73,18.61 50.00,7.50 59.27,18.61 56.57,30.68'
];

const DIAGONAL_RAYS = [
  '68.03,59.29 83.67,70.97 70.97,83.67 59.29,68.03',
  '40.71,68.03 29.03,83.67 16.33,70.97 31.97,59.29',
  '31.97,40.71 16.33,29.03 29.03,16.33 40.71,31.97',
  '59.29,31.97 70.97,16.33 83.67,29.03 68.03,40.71'
];

const CENTER_M =
  '35.90,62.17 35.90,37.83 42.08,37.83 50.00,50.19 57.92,37.83 64.10,37.83 64.10,62.17 58.50,62.17 58.50,47.68 51.35,58.50 48.65,58.50 41.50,47.68 41.50,62.17';

/**
 * Modernized Multirays 8-ray sun + geometric "M" emblem.
 * Honors the company's original 8-ray sun and centered M in a restrained
 * Deep Architectural Navy squircle badge with Brushed Brass rays.
 */
export function BrandMark({
  size = 28,
  bgColor,
  sunColor,
  style
}) {
  const { colors, isDark } = useShopTheme();
  const navy = bgColor || colors.brandNavy || '#0F2D5E';
  const brass = sunColor || colors.brandBrass || '#DDB259';

  return (
    <Svg width={size} height={size} viewBox="0 0 100 100" style={style}>
      <Rect
        x="1"
        y="1"
        width="98"
        height="98"
        rx="23"
        ry="23"
        fill={navy}
        stroke={isDark ? 'rgba(255, 255, 255, 0.16)' : 'none'}
        strokeWidth={isDark ? '2' : '0'}
      />
      {CARDINAL_RAYS.map((points, index) => (
        <Polygon key={`c-${index}`} points={points} fill={brass} />
      ))}
      {DIAGONAL_RAYS.map((points, index) => (
        <Polygon key={`d-${index}`} points={points} fill={brass} />
      ))}
      <Circle cx="50" cy="50" r="25.31" fill={brass} />
      <Polygon points={CENTER_M} fill={navy} />
    </Svg>
  );
}

export function BrandLogo({
  width = 120,
  style
}) {
  const { colors } = useShopTheme();
  const markSize = Math.max(22, Math.round(width * 0.24));
  const fontSize = Math.max(14, Math.round(width * 0.155));
  const gap = Math.max(7, Math.round(width * 0.068));

  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel="Multirays"
      style={[styles.row, { gap, minHeight: Math.max(markSize, 28) }, style]}
    >
      <BrandMark size={markSize} />
      <Text
        style={[
          styles.wordmark,
          {
            color: colors.ink,
            fontSize,
            lineHeight: Math.round(fontSize * 1.15)
          }
        ]}
        numberOfLines={1}
      >
        Multirays
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    flexShrink: 0,
    paddingVertical: 2
  },
  wordmark: {
    fontFamily: Fonts.sansBold,
    fontWeight: '700',
    letterSpacing: -0.4
  }
});
