import React from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import Svg, { Line, Rect } from 'react-native-svg';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { CategoryIcon } from './CategoryIcon';

export function ProductVisual({
  product,
  size = 56
}) {
  const {
    colors
  } = useShopTheme();
  if (product.localImage) {
    return <View style={[styles.imageWrap, {
      backgroundColor: colors.imageBackdrop
    }]}>
        <Image source={product.localImage} resizeMode="contain" style={styles.image} accessibilityLabel={product.name || 'Product'} />
      </View>;
  }
  const finish = product.scanSpace;
  if (finish?.enabled && finish.color && /^#[0-9a-f]{6}$/i.test(finish.color) && ['paint', 'wood', 'tile', 'vinyl'].includes(finish.materialType)) {
    const isPlank = finish.materialType === 'wood' || finish.materialType === 'vinyl';
    const isTile = finish.materialType === 'tile';
    return <View style={styles.swatchContainer}>
        <View style={[styles.swatch, {
        backgroundColor: finish.color
      }]}>
          {isPlank && <Svg style={StyleSheet.absoluteFill} viewBox="0 0 100 100" preserveAspectRatio="none">
              {[20, 40, 60, 80].map(y => <Line key={y} x1="0" y1={y} x2="100" y2={y} stroke="rgba(38,54,48,0.22)" strokeWidth="1.5" />)}
              <Line x1="35" y1="0" x2="35" y2="20" stroke="rgba(38,54,48,0.16)" strokeWidth="1" />
              <Line x1="68" y1="20" x2="68" y2="40" stroke="rgba(38,54,48,0.16)" strokeWidth="1" />
              <Line x1="25" y1="40" x2="25" y2="60" stroke="rgba(38,54,48,0.16)" strokeWidth="1" />
              <Line x1="74" y1="60" x2="74" y2="80" stroke="rgba(38,54,48,0.16)" strokeWidth="1" />
              <Line x1="46" y1="80" x2="46" y2="100" stroke="rgba(38,54,48,0.16)" strokeWidth="1" />
            </Svg>}
          {isTile && <Svg style={StyleSheet.absoluteFill} viewBox="0 0 100 100" preserveAspectRatio="none">
              <Rect x="1" y="1" width="98" height="98" fill="none" stroke="rgba(255,255,255,0.65)" strokeWidth="2" />
              <Line x1="50" y1="0" x2="50" y2="100" stroke="rgba(255,255,255,0.65)" strokeWidth="2" />
              <Line x1="0" y1="50" x2="100" y2="50" stroke="rgba(255,255,255,0.65)" strokeWidth="2" />
            </Svg>}
          {finish.materialType === 'paint' && <View style={styles.paintBadge}>
              <MaterialCommunityIcons name="brush" size={Math.min(size * 0.52, 34)} color="#263630" />
            </View>}
        </View>
      </View>;
  }
  return <View style={styles.iconFallback}>
      <CategoryIcon category={product.category} size={size} color={colors.muted} />
    </View>;
}

const styles = StyleSheet.create({
  imageWrap: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center'
  },
  image: {
    width: '100%',
    height: '100%'
  },
  swatchContainer: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '14%'
  },
  swatch: {
    width: '100%',
    height: '100%',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(38,54,48,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden'
  },
  paintBadge: {
    padding: 10,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.82)'
  },
  iconFallback: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center'
  }
});
