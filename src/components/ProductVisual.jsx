import React from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import Svg, { Line, Rect } from 'react-native-svg';
import { Fonts, Radii, Type } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { CategoryIcon } from './CategoryIcon';

/**
 * Renders a studio-framed visual for every catalog item:
 * - Photographic items fill cleanly edge-to-edge (no awkward sidebars)
 * - Paints render as architectural pigment sample cards with sheen & volume
 * - Wood/vinyl/tile flooring renders as full-bleed surface material tiles
 * - 3D fixtures render as architectural dimension cards with swatch accent
 * - Technical hardware items render on calm stone/basalt tiles with monochrome glyph & SKU
 */
export function ProductVisual({
  product,
  size = 56
}) {
  const {
    colors,
    isDark
  } = useShopTheme();
  const compact = size <= 36;

  if (product.localImage) {
    return <View style={[styles.imageWrap, {
      backgroundColor: '#e2e2e2'
    }]}>
        <Image source={product.localImage} resizeMode="cover" style={styles.image} accessibilityLabel={product.name || 'Product'} />
        {isDark ? <View pointerEvents="none" style={styles.darkPhotoScrim} /> : null}
      </View>;
  }

  const finish = product.scanSpace;
  if (finish?.enabled && finish.color && /^#[0-9a-f]{6}$/i.test(finish.color)) {
    if (finish.materialType === 'paint') {
      const specLabel = [finish.paintFinish, finish.packageVolume ? `${finish.packageVolume} L` : null].filter(Boolean).join(' · ');
      return <View style={[styles.paintCard, {
        backgroundColor: colors.surface
      }]}>
          <View style={[styles.paintField, {
          backgroundColor: finish.color
        }]} />
          {!compact ? <View style={[styles.paintFooter, {
          backgroundColor: colors.surface,
          borderTopColor: colors.line
        }]}>
              <Text style={[styles.specText, {
            color: colors.muted,
            fontFamily: Fonts.sansMedium
          }]} numberOfLines={1}>
                {specLabel || finish.color.toUpperCase()}
              </Text>
            </View> : null}
        </View>;
    }

    if (['wood', 'tile', 'vinyl'].includes(finish.materialType)) {
      const isPlank = finish.materialType === 'wood' || finish.materialType === 'vinyl';
      const isTile = finish.materialType === 'tile';
      return <View style={[styles.materialFull, {
        backgroundColor: finish.color
      }]}>
          {isPlank && <Svg style={StyleSheet.absoluteFill} viewBox="0 0 100 100" preserveAspectRatio="none">
              {[20, 40, 60, 80].map(y => <Line key={y} x1="0" y1={y} x2="100" y2={y} stroke="rgba(27,25,23,0.22)" strokeWidth="1.2" />)}
              <Line x1="34" y1="0" x2="34" y2="20" stroke="rgba(27,25,23,0.16)" strokeWidth="1" />
              <Line x1="68" y1="20" x2="68" y2="40" stroke="rgba(27,25,23,0.16)" strokeWidth="1" />
              <Line x1="26" y1="40" x2="26" y2="60" stroke="rgba(27,25,23,0.16)" strokeWidth="1" />
              <Line x1="74" y1="60" x2="74" y2="80" stroke="rgba(27,25,23,0.16)" strokeWidth="1" />
              <Line x1="46" y1="80" x2="46" y2="100" stroke="rgba(27,25,23,0.16)" strokeWidth="1" />
            </Svg>}
          {isTile && <Svg style={StyleSheet.absoluteFill} viewBox="0 0 100 100" preserveAspectRatio="none">
              <Rect x="1" y="1" width="98" height="98" fill="none" stroke="rgba(255,255,255,0.55)" strokeWidth="1.5" />
              <Line x1="50" y1="0" x2="50" y2="100" stroke="rgba(255,255,255,0.55)" strokeWidth="1.5" />
              <Line x1="0" y1="50" x2="100" y2="50" stroke="rgba(255,255,255,0.55)" strokeWidth="1.5" />
            </Svg>}
          {!compact && finish.coveragePerPack ? <View style={styles.materialTag}>
              <Text style={[styles.materialTagText, Type.tabular, {
            fontFamily: Fonts.sansMedium
          }]}>
                {finish.coveragePerPack} m²
              </Text>
            </View> : null}
        </View>;
    }

    if (finish.materialType === 'object' && finish.modelDimensions) {
      const {
        width,
        depth,
        height
      } = finish.modelDimensions;
      return <View style={[styles.studioTile, {
        backgroundColor: colors.fill
      }]}>
          <View style={[styles.objectAccentBar, {
          backgroundColor: finish.color
        }]} />
          <CategoryIcon category={product.category} size={compact ? 22 : Math.min(size * 0.56, 36)} color={colors.muted} />
          {!compact ? <Text style={[styles.dimLabel, Type.tabular, {
          color: colors.muted,
          fontFamily: Fonts.sansMedium
        }]} numberOfLines={1}>
              {width} × {depth} × {height} m
            </Text> : null}
        </View>;
    }
  }

  return <View style={[styles.studioTile, {
    backgroundColor: colors.fill
  }]}>
      <CategoryIcon category={product.category} size={compact ? 22 : Math.min(size * 0.56, 36)} color={colors.muted} />
      {!compact && product.sku ? <Text style={[styles.skuLabel, Type.tabular, {
      color: colors.tertiary,
      fontFamily: Fonts.sansMedium
    }]} numberOfLines={1}>
          {product.sku}
        </Text> : null}
    </View>;
}

const styles = StyleSheet.create({
  imageWrap: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative'
  },
  image: {
    width: '100%',
    height: '100%'
  },
  darkPhotoScrim: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(20, 18, 16, 0.08)'
  },
  paintCard: {
    width: '100%',
    height: '100%'
  },
  paintField: {
    flex: 1
  },
  paintFooter: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth
  },
  specText: {
    fontSize: 11,
    lineHeight: 14
  },
  materialFull: {
    width: '100%',
    height: '100%',
    position: 'relative'
  },
  materialTag: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    backgroundColor: 'rgba(20, 19, 17, 0.72)',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8
  },
  materialTagText: {
    color: '#f2eee7',
    fontSize: 11,
    lineHeight: 14
  },
  studioTile: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    padding: 12,
    position: 'relative'
  },
  objectAccentBar: {
    position: 'absolute',
    top: 12,
    left: 12,
    width: 24,
    height: 6,
    borderRadius: Radii.pill
  },
  dimLabel: {
    fontSize: 11,
    lineHeight: 14
  },
  skuLabel: {
    fontSize: 11,
    lineHeight: 14
  }
});
