import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { ProductVisual } from '@/components/ProductVisual';
import { PressableScale } from '@/components/ui/PressableScale';
import { QuickAddButton } from '@/components/ui/QuickAddButton';
import { ShelfLabel } from '@/components/ui/ShelfLabel';
import { Radii, Type } from '@/constants/theme';
import { splitName } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { useReservationCart } from '@/store/cartStore';

const FEW = 5;

/** A product as every list shows it: picture, name, size and shelf label. The label sits at the bottom, so a row lines up. */
export function ProductCard({ product, style }) {
  const { colors } = useShopTheme();
  const branchId = useReservationCart(s => s.branchId);
  const addItem = useReservationCart(s => s.addItem);
  const { title, detail } = splitName(product.name);
  const left = branchId ? product.availableQuantity : undefined;
  const open = () => router.push(`/product/${product._id}`);

  return <View style={[styles.card, style]}>
      <PressableScale haptic scaleTo={0.98} onPress={open} accessibilityLabel={product.name} style={[styles.picture, left === 0 && styles.gone]}>
        <ProductVisual product={product} />
      </PressableScale>
      <View style={styles.add}>
        <QuickAddButton
          disabled={left === 0}
          onPress={() => addItem({ id: product._id, name: product.name, price: product.sellingPrice, unit: product.unit }, 1, false)}
          accessibilityLabel={`Add ${product.name} to bag`}
        />
      </View>
      <Pressable
        onPress={() => {
          haptics.tap();
          open();
        }}
        accessible={false}
        style={styles.body}
      >
        <Text style={[Type.subhead, Type.semi, { color: colors.ink }]} numberOfLines={3}>{title}</Text>
        {detail ? <Text style={[Type.footnote, { color: colors.muted }]} numberOfLines={1}>{detail}</Text> : null}
        <View style={styles.bottom}>
          {left <= FEW ? <Text style={[Type.footnote, Type.medium, { color: left === 0 ? colors.danger : colors.warning }]}>
              {left === 0 ? 'Out of stock' : `Only ${left} left`}
            </Text> : null}
          <ShelfLabel price={product.sellingPrice} unit={product.unit} />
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
  card: { gap: 12 },
  picture: { width: '100%', aspectRatio: 1, borderRadius: Radii.card, borderCurve: 'continuous', overflow: 'hidden' },
  gone: { opacity: 0.5 },
  // over the picture's lower right corner: as wide as the card, so as tall as the square picture
  add: { position: 'absolute', top: 0, left: 0, right: 0, aspectRatio: 1, alignItems: 'flex-end', justifyContent: 'flex-end', padding: 8, pointerEvents: 'box-none' },
  body: { flex: 1, gap: 2 },
  bottom: { flex: 1, justifyContent: 'flex-end', gap: 4, paddingTop: 8 },
  grid: { gap: 28 },
  row: { flexDirection: 'row', gap: 12 },
  cell: { flex: 1 }
});
