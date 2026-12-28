import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Radii } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';

/** What the shop writes down for you, on one card: the bag's list, a reservation. */
export function Paper({ children, style, padding = 16 }) {
  const { colors } = useShopTheme();
  return <View style={[styles.sheet, { backgroundColor: colors.surface, padding }, style]}>{children}</View>;
}

/** The thin line between two parts of it. */
export function PaperLine({ style }) {
  const { colors } = useShopTheme();
  return <View style={[styles.line, { backgroundColor: colors.line }, style]} />;
}

const styles = StyleSheet.create({
  sheet: { borderRadius: Radii.card, borderCurve: 'continuous' },
  line: { height: StyleSheet.hairlineWidth }
});
