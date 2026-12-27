import React from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { STORE_PRODUCTS } from '@/data/catalog';
import { CategoryIcon } from './CategoryIcon';

// Grain that lies over the floor's own colour, so a floor the shop adds later gets it too
const GRAIN = {
  wood: require('@/assets/store/floor-wood.webp'),
  vinyl: require('@/assets/store/floor-wood.webp'),
  tile: require('@/assets/store/floor-tile.webp')
};

/** A product's picture, edge to edge: its photo, its paint colour or its floor. What has none of these gets a line drawing. */
export function ProductVisual({ product, icon = 40 }) {
  const { colors, isDark } = useShopTheme();
  const finish = product.scanSpace;
  const color = finish?.enabled && /^#[0-9a-f]{6}$/i.test(finish.color || '') ? finish.color : null;

  if (product.localImage) {
    return <View style={[styles.fill, { backgroundColor: colors.studio }]}>
        <Image source={product.localImage} resizeMode="cover" style={styles.image} accessibilityLabel={product.name || 'Product'} />
        {isDark ? <View pointerEvents="none" style={styles.dim} /> : null}
      </View>;
  }
  if (color && finish.materialType === 'paint') return <View style={[styles.fill, { backgroundColor: color }]} />;
  if (color && GRAIN[finish.materialType]) {
    return <View style={[styles.fill, { backgroundColor: color }]}>
        <Image source={GRAIN[finish.materialType]} resizeMode="cover" style={styles.image} />
      </View>;
  }
  return <View style={[styles.fill, styles.drawn, { backgroundColor: colors.studio }]}>
      <CategoryIcon category={product.category} productId={product._id} size={icon} color={isDark ? colors.muted : '#4A4D54'} strokeWidth={1.25} />
    </View>;
}

/** A category is pictured by the first of its goods that has a photo, or else a floor. */
export function CategoryVisual({ category, icon }) {
  const goods = STORE_PRODUCTS.filter(p => p.category === category);
  const shown = goods.find(p => p.localImage) || goods.find(p => GRAIN[p.scanSpace?.materialType]) || { category, name: category };
  return <ProductVisual product={{ ...shown, name: category, _id: shown.localImage ? shown._id : undefined }} icon={icon} />;
}

const styles = StyleSheet.create({
  fill: { width: '100%', height: '100%', overflow: 'hidden' },
  image: { width: '100%', height: '100%' },
  drawn: { alignItems: 'center', justifyContent: 'center' },
  dim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(22, 21, 20, 0.14)' }
});
