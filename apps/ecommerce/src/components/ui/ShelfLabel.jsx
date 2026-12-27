import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Radii, Type } from '@/constants/theme';
import { formatPrice } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';

/** The price as the paper label on a shop shelf. */
export function ShelfLabel({ price, unit, big = false, style }) {
  const { colors } = useShopTheme();
  return <View style={[styles.label, big && styles.big, { backgroundColor: colors.surface }, style]}>
      <View style={[styles.hole, big && styles.bigHole, { backgroundColor: colors.background }]} />
      <Text style={[big ? styles.bigPrice : styles.price, { color: colors.ink }]} numberOfLines={1}>{formatPrice(price)}</Text>
      <Text style={[Type.footnote, { color: colors.muted }]} numberOfLines={1}>/ {unit}</Text>
    </View>;
}

const styles = StyleSheet.create({
  label: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 4,
    paddingLeft: 8,
    paddingRight: 10,
    borderRadius: Radii.tag,
    boxShadow: '0 1px 2px rgba(0, 0, 0, 0.1)'
  },
  big: { paddingVertical: 8, paddingLeft: 10, paddingRight: 14, gap: 6, borderRadius: 8 },
  hole: { width: 6, height: 6, borderRadius: 3, marginRight: 2, boxShadow: 'inset 0 1px 1px rgba(0, 0, 0, 0.2)' },
  bigHole: { width: 8, height: 8, borderRadius: 4 },
  price: { ...Type.headline, fontSize: 17 },
  bigPrice: { ...Type.title1, fontSize: 28 }
});
