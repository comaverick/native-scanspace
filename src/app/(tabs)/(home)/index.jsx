import React, { useMemo, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, Stack } from 'expo-router';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { BranchPickerModal } from '@/components/BranchPickerModal';
import { BrandLogo } from '@/components/BrandLogo';
import { CategoryIcon } from '@/components/CategoryIcon';
import { HeaderActions } from '@/components/HeaderActions';
import { ProductVisual } from '@/components/ProductVisual';
import { GlassSurface } from '@/components/ui/GlassSurface';
import { SectionHeading } from '@/components/ui/Grouped';
import { Icon } from '@/components/ui/Icon';
import { PressableScale } from '@/components/ui/PressableScale';
import { QuickAddButton } from '@/components/ui/QuickAddButton';
import { Radii, Spacing, Type } from '@/constants/theme';
import { formatPrice, getBranchById, getCatalogForBranch, STORE_PRODUCTS } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { useReservationCart } from '@/store/cartStore';
import { computeReservedStockMap, isReservationHeld, useReservationsStore } from '@/store/reservationsStore';

const heroImage = require('@/assets/store/hardware-hero-minimal.webp');
const scanSpaceImage = require('@/assets/store/scanspace-room-feature.webp');

const ESSENTIAL_IDS = ['prod-drill-18v', 'prod-claw-hammer', 'prod-fastener-kit', 'prod-paint-warm-white-4l', 'prod-floor-oak', 'prod-floor-stone-tile'];

function PosterScrim({
  id
}) {
  return <Svg pointerEvents="none" style={StyleSheet.absoluteFill} viewBox="0 0 100 100" preserveAspectRatio="none">
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#0a0a0c" stopOpacity="0" />
          <Stop offset="0.42" stopColor="#0a0a0c" stopOpacity="0.1" />
          <Stop offset="0.72" stopColor="#0a0a0c" stopOpacity="0.58" />
          <Stop offset="1" stopColor="#0a0a0c" stopOpacity="0.88" />
        </LinearGradient>
      </Defs>
      <Rect x="0" y="0" width="100" height="100" fill={`url(#${id})`} />
    </Svg>;
}

function shortPaintName(name) {
  return name.replace(/\s*Interior.*$/i, '').replace(/\s*·.*$/i, '').trim();
}

export default function HomeScreen() {
  const {
    colors
  } = useShopTheme();
  const branchId = useReservationCart(s => s.branchId);
  const setBranchId = useReservationCart(s => s.setBranchId);
  const addItem = useReservationCart(s => s.addItem);
  const showCart = useReservationCart(s => s.show);
  const reservations = useReservationsStore(s => s.records);

  const [branchModalOpen, setBranchModalOpen] = useState(false);

  const selectedBranch = getBranchById(branchId);
  const activePickup = useMemo(() => reservations.find(isReservationHeld) || null, [reservations]);
  const reservedMap = useMemo(() => computeReservedStockMap(reservations), [reservations]);
  const catalog = useMemo(() => getCatalogForBranch(branchId, reservedMap), [branchId, reservedMap]);

  const essentials = useMemo(() => {
    const byId = new Map(catalog.map(p => [p._id, p]));
    const picked = ESSENTIAL_IDS.map(id => byId.get(id)).filter(Boolean);
    return picked.length ? picked : catalog.slice(0, 6);
  }, [catalog]);

  const paintSwatches = useMemo(() => {
    const seen = new Set();
    return catalog.filter(p => {
      if (p.scanSpace?.materialType !== 'paint' || !p.scanSpace?.color) return false;
      const key = p.scanSpace.color.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 7);
  }, [catalog]);

  const categories = useMemo(() => [...new Set(STORE_PRODUCTS.map(p => p.category || 'Other'))].sort((a, b) => a.localeCompare(b)), []);

  function openSearch() {
    haptics.tap();
    router.push({
      pathname: '/products',
      params: {
        focusSearch: String(Date.now())
      }
    });
  }

  return <>
      <Stack.Title large>Anchor Hardware</Stack.Title>
      <HeaderActions />

      <ScrollView style={[styles.screen, {
      backgroundColor: colors.background
    }]} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {/* Contextual Branch & Quick Search Strip */}
        <View style={styles.contextBar}>
          <PressableScale haptic scaleTo={0.98} onPress={() => setBranchModalOpen(true)} style={[styles.branchChip, {
          backgroundColor: colors.surface
        }]}>
            <Icon sf="mappin.and.ellipse" ion="location-outline" size={14} color={colors.accent} />
            <Text style={[Type.footnote, styles.branchChipText, {
            color: colors.ink
          }]} numberOfLines={1}>
              {selectedBranch ? selectedBranch.name : 'Choose branch'}
            </Text>
            <Icon sf="chevron.down" ion="chevron-down" size={10} weight="semibold" color={colors.muted} />
          </PressableScale>

          <PressableScale onPress={openSearch} scaleTo={0.94} accessibilityRole="search" accessibilityLabel="Search products" style={[styles.searchCircle, {
          backgroundColor: colors.surface
        }]}>
            <Icon sf="magnifyingglass" ion="search" size={16} color={colors.ink} />
          </PressableScale>
        </View>

        {/* Live Active Pickup Strip (only when user has an active hold) */}
        {activePickup ? <PressableScale haptic scaleTo={0.985} onPress={() => router.push('/reservations')} style={[styles.livePickup, {
        backgroundColor: colors.surface
      }]}>
            <View style={[styles.liveDot, {
          backgroundColor: colors.success
        }]} />
            <View style={{
          flex: 1,
          gap: 1
        }}>
              <Text style={[Type.subhead, {
            color: colors.ink,
            fontWeight: '600'
          }]} numberOfLines={1}>
                Pickup Ready · {activePickup.reservationNumber}
              </Text>
              <Text style={[Type.caption, {
            color: colors.muted
          }]} numberOfLines={1}>
                {activePickup.branch.name} · Tap to view reference
              </Text>
            </View>
            <Icon sf="chevron.right" ion="chevron-forward" size={13} weight="semibold" color={colors.tertiary} />
          </PressableScale> : null}

        {/* Full-Bleed Editorial Hero Poster */}
        <PressableScale haptic scaleTo={0.985} onPress={() => router.push('/products')} style={styles.heroPoster}>
          <Image source={heroImage} resizeMode="cover" style={StyleSheet.absoluteFill} accessibilityLabel="Cordless drill, paint and tools arranged on a workbench" />
          <PosterScrim id="heroScrim" />

          <View style={styles.posterContent}>
            <Text style={styles.posterKicker}>SAME-DAY BRANCH PICKUP</Text>
            <Text style={styles.posterTitle}>
              Everything for{'\n'}your next project.
            </Text>
            <Text style={styles.posterSub}>
              Trade-grade tools, paint, and building supplies.
            </Text>

            <GlassSurface interactive colorScheme="dark" fallbackColor="rgba(255, 255, 255, 0.22)" style={styles.posterCta}>
              <Text style={styles.posterCtaText}>Explore Catalog</Text>
              <Icon sf="arrow.right" ion="arrow-forward" size={13} weight="bold" color="#ffffff" />
            </GlassSurface>
          </View>
        </PressableScale>

        {/* Sleek Single-Row Category Strip */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.horizontalRow} style={styles.bleedHorizontal}>
          {categories.map(category => <PressableScale key={category} haptic scaleTo={0.96} onPress={() => router.push({
          pathname: '/products',
          params: {
            category
          }
        })} style={[styles.catPill, {
          backgroundColor: colors.surface
        }]}>
              <CategoryIcon category={category} size={15} color={colors.ink} />
              <Text style={[Type.footnote, styles.catPillText, {
            color: colors.ink
          }]}>{category}</Text>
            </PressableScale>)}
        </ScrollView>

        {/* Curated Large-Format Essentials Carousel */}
        <View style={styles.section}>
          <SectionHeading title="Essentials" actionLabel="See All" onAction={() => {
          haptics.tap();
          router.push('/products');
        }} />

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.horizontalRow} style={styles.bleedHorizontal}>
            {essentials.map(product => {
            const outOfStock = Boolean(branchId && product.availableQuantity === 0);
            return <View key={product._id} style={styles.essentialCard}>
                  <PressableScale haptic scaleTo={0.97} onPress={() => router.push(`/product/${product._id}`)} style={[styles.essentialStage, {
                backgroundColor: colors.imageBackdrop
              }]}>
                    <ProductVisual product={product} size={62} />
                    <View style={styles.quickAddCorner}>
                      <QuickAddButton variant="floating" size={34} disabled={outOfStock} onPress={() => addItem({
                    id: product._id,
                    name: product.name,
                    price: product.sellingPrice,
                    unit: product.unit
                  }, 1, false)} accessibilityLabel={`Add ${product.name} to cart`} />
                    </View>
                  </PressableScale>

                  <Pressable onPress={() => {
                haptics.tap();
                router.push(`/product/${product._id}`);
              }} style={styles.essentialCopy}>
                    <Text style={[Type.caption, {
                  color: colors.muted
                }]} numberOfLines={1}>
                      {product.brand || product.category}
                    </Text>
                    <Text style={[Type.subhead, styles.essentialName, {
                  color: colors.ink
                }]} numberOfLines={2}>
                      {product.name}
                    </Text>
                    <Text style={[Type.callout, styles.essentialPrice, {
                  color: colors.ink
                }]}>
                      {formatPrice(product.sellingPrice)}
                    </Text>
                  </Pressable>
                </View>;
          })}
          </ScrollView>
        </View>

        {/* ScanSpace 3D Editorial Poster */}
        <PressableScale haptic scaleTo={0.985} onPress={() => router.push('/scanspace')} style={styles.scanPoster}>
          <Image source={scanSpaceImage} resizeMode="cover" style={StyleSheet.absoluteFill} accessibilityLabel="A bright living room with natural finishes" />
          <PosterScrim id="scanScrim" />

          <GlassSurface colorScheme="dark" fallbackColor="rgba(18, 18, 22, 0.55)" style={styles.scanTag}>
            <Icon sf="viewfinder" ion="scan" size={12} weight="semibold" color="#ffffff" />
            <Text style={styles.scanTagText}>ScanSpace 3D</Text>
          </GlassSurface>

          <View style={styles.posterContent}>
            <Text style={styles.scanPosterTitle}>
              See your space{'\n'}before you build.
            </Text>
            <Text style={styles.posterSub}>
              Scan rooms with ARKit and preview real store finishes.
            </Text>

            <GlassSurface interactive colorScheme="dark" fallbackColor="rgba(255, 255, 255, 0.22)" style={styles.posterCta}>
              <Text style={styles.posterCtaText}>Open Room Planner</Text>
              <Icon sf="chevron.right" ion="chevron-forward" size={12} weight="bold" color="#ffffff" />
            </GlassSurface>
          </View>
        </PressableScale>

        {/* Architectural Paint Palette Strip (Tactile Real Color Swatches) */}
        {paintSwatches.length > 0 ? <View style={styles.section}>
            <SectionHeading title="Color Studio" subtitle="Preview these wall finishes in ScanSpace" actionLabel="All Paints" onAction={() => {
          haptics.tap();
          router.push({
            pathname: '/products',
            params: {
              category: 'Paint'
            }
          });
        }} />

            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.horizontalRow} style={styles.bleedHorizontal}>
              {paintSwatches.map(paint => <PressableScale key={paint._id} haptic scaleTo={0.95} onPress={() => router.push(`/product/${paint._id}`)} style={styles.swatchItem}>
                  <View style={[styles.swatchDisc, {
              backgroundColor: paint.scanSpace.color,
              borderColor: colors.line
            }]} />
                  <Text style={[Type.footnote, styles.swatchName, {
              color: colors.ink
            }]} numberOfLines={1}>
                    {shortPaintName(paint.name)}
                  </Text>
                  <Text style={[Type.caption, {
              color: colors.muted
            }]}>{formatPrice(paint.sellingPrice)}</Text>
                </PressableScale>)}
            </ScrollView>
          </View> : null}

        {/* Minimal Branch Pickup Strip */}
        <PressableScale haptic scaleTo={0.985} onPress={showCart} style={[styles.pickupBanner, {
        backgroundColor: colors.surface
      }]}>
          <View style={styles.pickupBannerCopy}>
            <Text style={[Type.headline, {
            color: colors.ink
          }]}>Reserve online, pay in store</Text>
            <Text style={[Type.footnote, {
            color: colors.muted
          }]}>
              2-hour pickup holds across Makati, QC, and BGC — no account required.
            </Text>
          </View>
          <Icon sf="chevron.right" ion="chevron-forward" size={14} weight="semibold" color={colors.tertiary} />
        </PressableScale>

        {/* Subtle Brand Sign-Off */}
        <View style={styles.signOff}>
          <BrandLogo width={96} />
          <Text style={[Type.caption, {
          color: colors.tertiary
        }]}>
            © {new Date().getFullYear()} Anchor Hardware
          </Text>
        </View>
      </ScrollView>

      <BranchPickerModal visible={branchModalOpen} selectedBranchId={branchId} onSelect={setBranchId} onClose={() => setBranchModalOpen(false)} />
    </>;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1
  },
  content: {
    paddingHorizontal: Spacing.xl,
    paddingTop: Spacing.xs,
    paddingBottom: 56,
    gap: 24
  },
  contextBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10
  },
  branchChip: {
    flexShrink: 1,
    height: 36,
    paddingHorizontal: 13,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6
  },
  branchChipText: {
    fontWeight: '600',
    flexShrink: 1
  },
  searchCircle: {
    width: 36,
    height: 36,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  livePickup: {
    paddingHorizontal: 15,
    paddingVertical: 13,
    borderRadius: Radii.cardSm,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: Radii.pill
  },
  heroPoster: {
    height: 386,
    borderRadius: 26,
    borderCurve: 'continuous',
    overflow: 'hidden',
    justifyContent: 'flex-end'
  },
  posterContent: {
    padding: Spacing.xxl,
    gap: 6
  },
  posterKicker: {
    color: 'rgba(255, 255, 255, 0.72)',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1
  },
  posterTitle: {
    color: '#ffffff',
    fontSize: 31,
    lineHeight: 35,
    fontWeight: '700',
    letterSpacing: -0.7
  },
  posterSub: {
    color: 'rgba(255, 255, 255, 0.82)',
    fontSize: 14,
    lineHeight: 20,
    marginTop: 2
  },
  posterCta: {
    marginTop: 12,
    alignSelf: 'flex-start',
    height: 40,
    paddingHorizontal: 18,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7
  },
  posterCtaText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '600'
  },
  bleedHorizontal: {
    marginHorizontal: -Spacing.xl
  },
  horizontalRow: {
    paddingHorizontal: Spacing.xl,
    gap: 10
  },
  catPill: {
    height: 38,
    paddingHorizontal: 14,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7
  },
  catPillText: {
    fontWeight: '600'
  },
  section: {
    gap: 14
  },
  essentialCard: {
    width: 190,
    gap: 9
  },
  essentialStage: {
    width: 190,
    height: 190,
    borderRadius: 20,
    borderCurve: 'continuous',
    overflow: 'hidden',
    position: 'relative'
  },
  quickAddCorner: {
    position: 'absolute',
    right: 10,
    bottom: 10
  },
  essentialCopy: {
    gap: 2,
    paddingHorizontal: 2
  },
  essentialName: {
    fontWeight: '600'
  },
  essentialPrice: {
    fontWeight: '700',
    marginTop: 2
  },
  scanPoster: {
    height: 316,
    borderRadius: 26,
    borderCurve: 'continuous',
    overflow: 'hidden',
    justifyContent: 'flex-end',
    position: 'relative'
  },
  scanTag: {
    position: 'absolute',
    top: 16,
    left: 16,
    height: 30,
    paddingHorizontal: 11,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6
  },
  scanTagText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '600'
  },
  scanPosterTitle: {
    color: '#ffffff',
    fontSize: 27,
    lineHeight: 31,
    fontWeight: '700',
    letterSpacing: -0.6
  },
  swatchItem: {
    width: 96,
    alignItems: 'center',
    gap: 6
  },
  swatchDisc: {
    width: 82,
    height: 82,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth
  },
  swatchName: {
    fontWeight: '600',
    textAlign: 'center'
  },
  pickupBanner: {
    padding: Spacing.lg,
    borderRadius: Radii.card,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12
  },
  pickupBannerCopy: {
    flex: 1,
    gap: 3
  },
  signOff: {
    paddingTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    opacity: 0.75
  }
});
