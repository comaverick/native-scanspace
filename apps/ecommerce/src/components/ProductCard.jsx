import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { ProductVisual } from '@/components/ProductVisual';
import { PressableScale } from '@/components/ui/PressableScale';
import { QuickAddButton } from '@/components/ui/QuickAddButton';
import { Radii, Type } from '@/constants/theme';
import { formatPrice, splitName } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { useReservationCart } from '@/store/cartStore';

/** A product as every list shows it: picture, name, size, stock and price. The price sits at the bottom, so a row lines up. */
export function ProductCard({ product, pictureHeight, swatch = false, style }) {
  const { colors } = useShopTheme();
  const branchId = useReservationCart(s => s.branchId);
  const addItem = useReservationCart(s => s.addItem);
  const { title, detail } = splitName(product.name);
  const outOfStock = Boolean(branchId && product.availableQuantity === 0);
  const stock = !branchId ? 'Select branch' : outOfStock ? 'Out of stock' : `${product.availableQuantity} in stock`;
  const open = () => router.push(`/product/${product._id}`);

  return <View style={[styles.card, { backgroundColor: colors.surface }, style]}>
      <PressableScale haptic scaleTo={0.98} onPress={open} accessibilityLabel={product.name} style={[styles.picture, pictureHeight ? { height: pictureHeight } : styles.square]}>
        {swatch ? <View style={[styles.swatch, { backgroundColor: product.scanSpace.color }]} /> : <ProductVisual product={product} size={52} />}
        <View style={styles.add}>
          <QuickAddButton
            variant="floating"
            size={36}
            disabled={outOfStock}
            onPress={() => addItem({ id: product._id, name: product.name, price: product.sellingPrice, unit: product.unit }, 1, false)}
            accessibilityLabel={`Add ${product.name} to bag`}
          />
        </View>
      </PressableScale>
      <Pressable
        onPress={() => {
          haptics.tap();
          open();
        }}
        style={styles.body}
      >
        <Text style={[Type.subhead, styles.name, { color: colors.ink }]} numberOfLines={3}>{title}</Text>
        {detail ? <Text style={[Type.footnote, { color: colors.muted }]} numberOfLines={1}>{detail}</Text> : null}
        <View style={styles.bottom}>
          <View style={styles.stock}>
            <View style={[styles.dot, { backgroundColor: !branchId ? colors.tertiary : outOfStock ? colors.danger : colors.success }]} />
            <Text style={[Type.footnote, Type.tabular, { color: outOfStock ? colors.danger : colors.muted }]} numberOfLines={1}>{stock}</Text>
          </View>
          <View style={styles.price}>
            <Text style={[Type.headline, Type.tabular, { color: colors.ink }]}>{formatPrice(product.sellingPrice)}</Text>
            <Text style={[Type.footnote, { color: colors.muted }]}>/ {product.unit}</Text>
          </View>
        </View>
      </Pressable>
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
  picture: { width: '100%', overflow: 'hidden' },
  square: { aspectRatio: 1 },
  swatch: { flex: 1 },
  add: { position: 'absolute', right: 8, bottom: 8 },
  body: { flex: 1, padding: 12, gap: 4 },
  name: { ...Type.headline, fontSize: 15, lineHeight: 20 },
  bottom: { flex: 1, justifyContent: 'flex-end', gap: 4, paddingTop: 4 },
  stock: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  price: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 4 },
  grid: { gap: 12 },
  row: { flexDirection: 'row', gap: 12 },
  cell: { flex: 1 }
});
