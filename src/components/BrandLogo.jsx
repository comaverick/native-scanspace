import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Polygon } from 'react-native-svg';
import { Fonts } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';

const LEFT_M = '12,84 12,36 23.5,36 47.2,64.5 47.2,83 23.5,55 23.5,84';
const RIGHT_M = '88,84 88,36 76.5,36 52.8,64.5 52.8,83 76.5,55 76.5,84';
const RAYS = [
  '37.55,48.53 22.14,28.79 27.38,25.12 40.66,46.35',
  '42.38,45.48 32.72,19.17 39.01,17.18 46.19,44.28',
  '47.9,44 46.5,14 53.5,14 52.1,44',
  '53.81,44.28 60.99,17.18 67.28,19.17 57.62,45.48',
  '59.34,46.35 72.62,25.12 77.86,28.79 62.45,48.53'
];

export function BrandMark({
  size = 28,
  inkColor,
  accentColor,
  style
}) {
  const {
    colors
  } = useShopTheme();
  const ink = inkColor || colors.ink;
  const accent = accentColor || colors.accent;
  return <Svg width={size} height={Math.round(size * (70 / 76))} viewBox="12 14 76 70" style={style}>
      <Polygon points={LEFT_M} fill={ink} />
      <Polygon points={RIGHT_M} fill={ink} />
      {RAYS.map((points, index) => <Polygon key={index} points={points} fill={accent} />)}
    </Svg>;
}

export function BrandLogo({
  width = 152,
  style
}) {
  const {
    colors
  } = useShopTheme();
  const markSize = Math.max(18, Math.round(width * 0.25));
  const fontSize = Math.max(11, Math.round(width * 0.125));
  const gap = Math.max(6, Math.round(width * 0.055));
  return <View accessible accessibilityRole="image" accessibilityLabel="Multirays" style={[styles.row, {
    gap
  }, style]}>
      <BrandMark size={markSize} />
      <Text style={[styles.wordmark, {
      color: colors.ink,
      fontSize,
      lineHeight: Math.round(fontSize * 1.15),
      letterSpacing: Math.max(1, width * 0.011)
    }]} numberOfLines={1}>
        MULTIRAYS
      </Text>
    </View>;
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start'
  },
  wordmark: {
    fontFamily: Fonts.sansBold,
    fontWeight: '700',
    marginTop: 1
  }
});
