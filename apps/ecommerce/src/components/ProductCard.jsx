import React, { useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { ProductVisual } from '@/components/ProductVisual';
import { PressableScale } from '@/components/ui/PressableScale';
import { QuickAddButton } from '@/components/ui/QuickAddButton';
import { Price } from '@/components/ui/Price';
import { Radii, Type } from '@/constants/theme';
import { splitName } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { useReservationCart } from '@/store/cartStore';

const FEW = 5;
// under a mouse the picture comes a little nearer
const ZOOM = Platform.OS === 'web' ? { transitionProperty: 'transform', transitionDuration: '700ms', transitionTimingFunction: 'cubic-bezier(0.16, 1, 0.3, 1)' } : null;

/**
 * A product as every list shows it, on one card: picture, name, size, price and a plus. The price sits at the bottom, so a row lines up.
 * `big` is the one on Home, and `wrap` puts something round the picture.
 */
export function ProductCard({ product, big = false, wrap, style }) {
  const { colors } = useShopTheme();
  const branchId = useReservationCart(s => s.branchId);
  const addItem = useReservationCart(s => s.addItem);
  const [near, setNear] = useState(false);
  const { title, detail } = splitName(product.name);
  const left = branchId ? product.availableQuantity : undefined;
  const open = () => router.push(`/product/${product._id}`);
  const picture = <View style={[styles.grow, ZOOM, near && styles.near]}><ProductVisual product={product} /></View>;

  return <View style={[styles.card, { backgroundColor: colors.surface }, style]}>
      <PressableScale haptic scaleTo={0.98} onPress={open} onHoverIn={() => setNear(true)} onHoverOut={() => setNear(false)} accessibilityLabel={product.name} style={[styles.picture, left === 0 && styles.gone]}>
        {wrap ? wrap(picture) : picture}
      </PressableScale>
      <Pressable
        onPress={() => {
          haptics.tap();
          open();
        }}
        accessible={false}
        style={[styles.body, big && styles.roomyBody]}
      >
        <Text style={[Type.subhead, Type.medium, { color: colors.ink }]} numberOfLines={3}>{title}</Text>
        {detail ? <Text style={[Type.footnote, { color: colors.muted }]} numberOfLines={2}>{detail}</Text> : null}
        {left <= FEW ? <Text style={[Type.footnote, Type.medium, { color: left === 0 ? colors.danger : colors.warning }]}>
            {left === 0 ? 'Out of stock' : `Only ${left} left`}
          </Text> : null}
      </Pressable>
      <View style={[styles.bottom, big && styles.roomy]}>
        <Price price={product.sellingPrice} unit={product.unit} large={big} style={styles.grow} />
        <QuickAddButton
          size={big ? 52 : 44}
          disabled={left === 0}
          onPress={() => addItem({ id: product._id, name: product.name, price: product.sellingPrice, unit: product.unit }, 1, false)}
          accessibilityLabel={`Add ${product.name} to bag`}
        />
      </View>
    </View>;
}

/** Products in as many even columns as fit. */
export function ProductGrid({ products, columns }) {
  const rows = [];
  for (let i = 0; i < products.length; i += columns) rows.push(products.slice(i, i + columns));
  return <View style={styles.grid}>
      {rows.map(row => <View key={row[0]._id} style={styles.row}>
          {row.map(product => <ProductCard key={product._id} product={product} style={styles.cell} />)}
          {Array.from({ length: columns - row.length }, (_, i) => <View key={i} style={styles.cell} />)}
        </View>)}
    </View>;
}

const styles = StyleSheet.create({
  card: { borderRadius: Radii.card, borderCurve: 'continuous', overflow: 'hidden' },
  picture: { width: '100%', aspectRatio: 1, overflow: 'hidden' },
  near: { transform: [{ scale: 1.05 }] },
  gone: { opacity: 0.5 },
  body: { flexGrow: 1, gap: 2, paddingTop: 12, paddingHorizontal: 12 },
  bottom: { minHeight: 44, flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 12, paddingTop: 8 },
  roomyBody: { paddingHorizontal: 16 },
  roomy: { paddingHorizontal: 16, paddingBottom: 16, alignItems: 'center' },
  grow: { flex: 1 },
  grid: { gap: 12 },
  row: { flexDirection: 'row', gap: 12 },
  cell: { flex: 1 }
});
