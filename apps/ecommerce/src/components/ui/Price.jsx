import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Type } from '@/constants/theme';
import { formatPrice } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';

/** The price with "per piece" under it, or beside it when `big`; `large` is for a card with room. */
export function Price({ price, unit, big = false, large = false, style }) {
  const { colors } = useShopTheme();
  return <View style={[big && styles.beside, style]}>
      <Text style={[big ? Type.largeTitle : styles.price, large && styles.large, { color: colors.ink }]} numberOfLines={1}>{formatPrice(price)}</Text>
      <Text style={[big ? Type.body : Type.footnote, { color: colors.muted }]} numberOfLines={1}>per {unit}</Text>
    </View>;
}

const styles = StyleSheet.create({
  price: { ...Type.title2, lineHeight: 26 },
  large: { fontSize: 26, lineHeight: 30 },
  beside: { flexDirection: 'row', alignItems: 'baseline', gap: 8 }
});
