import React from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { isWhite } from '@/lib/paint';
import { useProductPhoto } from '@/lib/productPhotos';
import { CategoryIcon } from './CategoryIcon';

const CAN = require('@/assets/store/product-paint.webp');
// the bench under the lamp
const PLATE = require('@/assets/store/bench/plate.webp');

// Grain that lies over the floor's own colour, so a floor the shop adds later gets it too
const GRAIN = {
  wood: require('@/assets/store/floor-wood.webp'),
  vinyl: require('@/assets/store/floor-wood.webp'),
  tile: require('@/assets/store/floor-tile.webp')
};

/**
 * A product's picture, edge to edge: the photo the shop added, else a paint on its own colour, a floor as itself, anything else on the lit bench. What has
 * no photo gets a line drawing. `top` and `bottom` keep the product away from what lies over the picture there.
 */
export function ProductVisual({ product, icon = 56, top = 0, bottom = 0 }) {
  const { colors, isDark } = useShopTheme();
  const shopPhoto = useProductPhoto(product.photo);
  const kind = product.scanSpace?.materialType;
  const paint = kind === 'paint' ? product.scanSpace.color : null;
  const photo = product.localImage || (kind === 'paint' ? CAN : null);

  // Empty until the shop's photo is there, and as if there were none when it can't be loaded.
  if (shopPhoto || (product.photo && shopPhoto === undefined)) {
    return <View style={[styles.fill, { backgroundColor: colors.studio }]}>
        {shopPhoto ? <Image source={{ uri: shopPhoto }} resizeMode="cover" style={styles.fill} accessibilityLabel={product.name || 'Product'} /> : null}
      </View>;
  }
  if (GRAIN[kind] && product.scanSpace.color && !photo) {
    return <View style={[styles.fill, { backgroundColor: product.scanSpace.color }]}>
        <Image source={GRAIN[kind]} resizeMode="cover" style={styles.fill} />
      </View>;
  }
  return <View style={[styles.fill, { backgroundColor: paint || colors.studio }, paint && !isDark && isWhite(paint) && [styles.edge, { borderColor: colors.line }]]}>
      {isDark && !paint ? <Image source={PLATE} fadeDuration={0} resizeMode="stretch" style={styles.plate} /> : null}
      <View style={[styles.place, { top, bottom }]}>
        {photo ? <Image source={photo} resizeMode="contain" style={styles.cutOut} accessibilityLabel={product.name || 'Product'} />
          : <CategoryIcon category={product.category} productId={product._id} size={icon} color={colors.ink} strokeWidth={1.25} />}
      </View>
    </View>;
}

const styles = StyleSheet.create({
  fill: { width: '100%', height: '100%', overflow: 'hidden' },
  plate: { position: 'absolute', width: '100%', height: '100%' },
  place: { position: 'absolute', left: 0, right: 0, alignItems: 'center', justifyContent: 'center' },
  cutOut: { width: '90%', height: '90%' },
  edge: { borderBottomWidth: StyleSheet.hairlineWidth }
});
