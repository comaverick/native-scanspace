import React, { useMemo, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { BranchPickerModal } from '@/components/BranchPickerModal';
import { BrandLogo } from '@/components/BrandLogo';
import { CategoryIcon } from '@/components/CategoryIcon';
import { HeaderActions } from '@/components/HeaderActions';
import { ProductVisual } from '@/components/ProductVisual';
import { GroupedSection, ListRow, SectionHeading } from '@/components/ui/Grouped';
import { Icon } from '@/components/ui/Icon';
import { PressableScale } from '@/components/ui/PressableScale';
import { QuickAddButton } from '@/components/ui/QuickAddButton';
import { Fonts, Radii, Spacing, Type } from '@/constants/theme';
import { formatPrice, getBranchById, getCatalogForBranch, STORE_PRODUCTS } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { useReservationCart } from '@/store/cartStore';
import { computeReservedStockMap, isReservationHeld, useReservationsStore } from '@/store/reservationsStore';

const heroImage = require('@/assets/store/multirays-hero.webp');
const scanSpaceImage = require('@/assets/store/scanspace-room-feature.webp');

const POPULAR_IDS = ['prod-drill-18v', 'prod-claw-hammer', 'prod-fastener-kit', 'prod-paint-warm-white-4l'];

const CATEGORY_ORDER = ['Power Tools', 'Hand Tools', 'Paint', 'Flooring', 'Fasteners', 'Electrical', 'Plumbing', 'Hardware', 'Safety'];

function shortPaintName(name) {
  return name.replace(/\s*Interior.*$/i, '').replace(/\s*·.*$/i, '').trim();
}

function shortFloorName(name) {
  return name.replace(/\s*·.*$/i, '').trim();
}

function chunkPairs(items) {
  const rows = [];
  for (let i = 0; i < items.length; i += 2) {
    rows.push(items.slice(i, i + 2));
  }
  return rows;
}

export default function HomeScreen() {
  const { colors } = useShopTheme();
  const branchId = useReservationCart(s => s.branchId);
  const setBranchId = useReservationCart(s => s.setBranchId);
  const addItem = useReservationCart(s => s.addItem);
  const reservations = useReservationsStore(s => s.records);

  const [branchModalOpen, setBranchModalOpen] = useState(false);

  const selectedBranch = getBranchById(branchId);
  const activePickup = useMemo(() => reservations.find(isReservationHeld) || null, [reservations]);
  const reservedMap = useMemo(() => computeReservedStockMap(reservations), [reservations]);
  const catalog = useMemo(() => getCatalogForBranch(branchId, reservedMap), [branchId, reservedMap]);

  const popularRows = useMemo(() => {
    const byId = new Map(catalog.map(p => [p._id, p]));
    const picked = POPULAR_IDS.map(id => byId.get(id)).filter(Boolean);
    return chunkPairs(picked.length ? picked : catalog.slice(0, 4));
  }, [catalog]);

  const paintProducts = useMemo(() => {
    const seen = new Set();
    return catalog.filter(p => {
      if (p.scanSpace?.materialType !== 'paint' || !p.scanSpace?.color) return false;
      const key = p.scanSpace.color.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [catalog]);

  const flooringProducts = useMemo(() => catalog.filter(p => p.category === 'Flooring'), [catalog]);

  const categories = useMemo(() => {
    const existing = new Set(STORE_PRODUCTS.map(p => p.category || 'Other'));
    const ordered = CATEGORY_ORDER.filter(c => existing.has(c));
    for (const c of existing) {
      if (!ordered.includes(c)) ordered.push(c);
    }
    return ordered;
  }, []);

  function openSearch() {
    haptics.tap();
    router.push({
      pathname: '/products',
      params: {
        focusSearch: String(Date.now())
      }
    });
  }

  function handleAdd(product) {
    if (!product) return;
    addItem({
      id: product._id,
      name: product.name,
      price: product.sellingPrice,
      unit: product.unit
    }, 1, false);
  }

  return <>
      <HeaderActions left={<BrandLogo width={118} />} />

      <ScrollView
        style={[styles.screen, { backgroundColor: colors.background }]}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        {/* Search bar + Store pickup selector */}
        <View style={styles.topControls}>
          <PressableScale
            onPress={openSearch}
            scaleTo={0.99}
            accessibilityRole="search"
            accessibilityLabel="Search tools, paint, tiles"
            style={[styles.searchBar, { backgroundColor: colors.fill }]}
          >
            <Icon sf="magnifyingglass" ion="search" size={16} strokeWidth={1.5} color={colors.tertiary} />
            <Text style={[Type.callout, { color: colors.tertiary, flex: 1 }]} numberOfLines={1}>
              Search tools, paint, tiles
            </Text>
          </PressableScale>

          <PressableScale
            haptic
            scaleTo={0.99}
            onPress={() => setBranchModalOpen(true)}
            style={[styles.branchCard, { backgroundColor: colors.surface }]}
          >
            <View style={styles.iconCol}>
              <Icon sf="mappin.and.ellipse" ion="location" size={18} strokeWidth={1.5} color={colors.muted} />
            </View>
            <View style={styles.branchCopy}>
              <Text style={[Type.caption, { color: colors.muted }]}>Pickup store</Text>
              <Text style={[Type.subhead, styles.mediumLabel, { color: colors.ink }]} numberOfLines={1}>
                {selectedBranch ? selectedBranch.name : 'Choose a branch'}
              </Text>
            </View>
            <View style={styles.branchTrailing}>
              <Text style={[Type.footnote, styles.mediumLabel, { color: colors.accent }]}>Change</Text>
              <Icon sf="chevron.right" ion="chevron-forward" size={14} strokeWidth={1.5} color={colors.tertiary} />
            </View>
          </PressableScale>
        </View>

        {/* Active pickup banner (shown only when user has an active hold) */}
        {activePickup ? (
          <PressableScale
            haptic
            scaleTo={0.99}
            onPress={() => router.push('/reservations')}
            style={[styles.activePickup, { backgroundColor: colors.surface }]}
          >
            <View style={styles.iconCol}>
              <Icon sf="bag.fill.badge.checkmark" ion="checkmark-circle" size={18} strokeWidth={1.5} color={colors.success} />
            </View>
            <View style={styles.branchCopy}>
              <Text style={[Type.subhead, styles.mediumLabel, { color: colors.ink }]} numberOfLines={1}>
                Pickup ready · {activePickup.reservationNumber}
              </Text>
              <Text style={[Type.caption, { color: colors.muted }]} numberOfLines={1}>
                {activePickup.branch.name} · Tap for receipt
              </Text>
            </View>
            <Icon sf="chevron.right" ion="chevron-forward" size={14} strokeWidth={1.5} color={colors.tertiary} />
          </PressableScale>
        ) : null}

        {/* Single-layer quiet monochrome category tiles */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.categoryScroll}
          style={styles.bleedHorizontal}
        >
          {categories.map(category => (
            <PressableScale
              key={category}
              haptic
              scaleTo={0.96}
              onPress={() => router.push({ pathname: '/products', params: { category } })}
              style={styles.catTile}
            >
              <View style={[styles.catSquircle, { backgroundColor: colors.surface }]}>
                <CategoryIcon category={category} size={22} color={colors.ink} strokeWidth={1.5} />
              </View>
              <Text style={[Type.caption, styles.catLabel, { color: colors.muted }]} numberOfLines={1}>
                {category}
              </Text>
            </PressableScale>
          ))}
        </ScrollView>

        {/* Compact branch-pickup promo card */}
        <PressableScale
          haptic
          scaleTo={0.99}
          onPress={() => router.push('/products')}
          style={[styles.promoBanner, { backgroundColor: colors.promoSurface }]}
        >
          <View style={styles.promoCopy}>
            <Text style={[styles.promoTag, { color: colors.promoEyebrow }]}>Same-day pickup</Text>
            <Text style={[styles.promoTitle, { color: colors.promoInk }]}>
              Reserve online,{'\n'}pay in store
            </Text>
            <Text style={[styles.promoSub, { color: colors.promoMuted }]}>Free 2-hour branch holds</Text>
            <View style={[styles.promoButton, { backgroundColor: colors.promoAction }]}>
              <Text style={[styles.promoBtnText, { color: colors.promoActionInk }]}>Browse catalog</Text>
              <Icon sf="chevron.right" ion="chevron-forward" size={14} strokeWidth={1.5} color={colors.promoActionInk} />
            </View>
          </View>

          <View style={styles.promoMedia}>
            <Image
              source={heroImage}
              resizeMode="cover"
              style={styles.promoImage}
              accessibilityLabel="Hardware tools, paint tin and flooring samples"
            />
          </View>
        </PressableScale>

        {/* Popular products — 2-column grid with fixed 12px gutters */}
        <View style={styles.section}>
          <SectionHeading
            title="Popular products"
            actionLabel="See all"
            onAction={() => {
              haptics.tap();
              router.push('/products');
            }}
          />

          <View style={styles.productGrid}>
            {popularRows.map((row, rowIndex) => (
              <View key={rowIndex} style={styles.productRow}>
                {row.map(product => {
                  const outOfStock = Boolean(branchId && product.availableQuantity === 0);
                  const stockLabel = !branchId ? 'Select branch' : outOfStock ? 'Out of stock' : `${product.availableQuantity} in stock`;
                  return (
                    <View key={product._id} style={[styles.productCard, { backgroundColor: colors.surface }]}>
                      <PressableScale
                        haptic
                        scaleTo={0.98}
                        onPress={() => router.push(`/product/${product._id}`)}
                        style={styles.productStage}
                      >
                        <ProductVisual product={product} size={52} />
                        <View style={styles.quickAddCorner}>
                          <QuickAddButton
                            variant="floating"
                            size={32}
                            disabled={outOfStock}
                            onPress={() => handleAdd(product)}
                            accessibilityLabel={`Add ${product.name} to bag`}
                          />
                        </View>
                      </PressableScale>

                      <Pressable
                        onPress={() => {
                          haptics.tap();
                          router.push(`/product/${product._id}`);
                        }}
                        style={styles.productBody}
                      >
                        <Text style={[styles.itemName, styles.itemNameTwoLine, { color: colors.ink }]} numberOfLines={2}>
                          {product.name}
                        </Text>

                        <View style={styles.stockRow}>
                          <View
                            style={[
                              styles.stockDot,
                              { backgroundColor: !branchId ? colors.tertiary : outOfStock ? colors.danger : colors.success }
                            ]}
                          />
                          <Text
                            style={[Type.caption, Type.tabular, { color: outOfStock ? colors.danger : colors.muted }]}
                            numberOfLines={1}
                          >
                            {stockLabel}
                          </Text>
                        </View>

                        <View style={styles.priceRow}>
                          <Text style={[styles.itemPrice, Type.tabular, { color: colors.ink }]}>
                            {formatPrice(product.sellingPrice)}
                          </Text>
                          <Text style={[Type.caption, { color: colors.tertiary }]}>/ {product.unit}</Text>
                        </View>
                      </Pressable>
                    </View>
                  );
                })}
                {row.length === 1 ? <View style={styles.productCardSpacer} /> : null}
              </View>
            ))}
          </View>
        </View>

        {/* Paint & wall colors shelf */}
        {paintProducts.length > 0 ? (
          <View style={styles.section}>
            <SectionHeading
              title="Paint & wall colors"
              subtitle="Preview finishes in ScanSpace 3D"
              actionLabel="See all"
              onAction={() => {
                haptics.tap();
                router.push({ pathname: '/products', params: { category: 'Paint' } });
              }}
            />

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.shelfScroll}
              style={styles.bleedHorizontal}
            >
              {paintProducts.map(paint => {
                const outOfStock = Boolean(branchId && paint.availableQuantity === 0);
                return (
                  <View key={paint._id} style={[styles.shelfCard, { backgroundColor: colors.surface }]}>
                    <PressableScale
                      haptic
                      scaleTo={0.98}
                      onPress={() => router.push(`/product/${paint._id}`)}
                      style={[styles.paintTop, { backgroundColor: paint.scanSpace.color }]}
                    >
                      <View style={styles.sizeTag}>
                        <Text style={[styles.sizeTagText, Type.tabular]}>{paint.scanSpace.packageVolume} L</Text>
                      </View>
                      <View style={styles.quickAddCorner}>
                        <QuickAddButton
                          variant="floating"
                          size={32}
                          disabled={outOfStock}
                          onPress={() => handleAdd(paint)}
                          accessibilityLabel={`Add ${paint.name} to bag`}
                        />
                      </View>
                    </PressableScale>

                    <Pressable
                      onPress={() => {
                        haptics.tap();
                        router.push(`/product/${paint._id}`);
                      }}
                      style={styles.shelfBody}
                    >
                      <Text style={[styles.itemName, { color: colors.ink }]} numberOfLines={1}>
                        {shortPaintName(paint.name)}
                      </Text>
                      <Text style={[Type.caption, { color: colors.muted }]} numberOfLines={1}>
                        {paint.scanSpace.paintFinish || 'Matte'} finish
                      </Text>
                      <View style={styles.priceRow}>
                        <Text style={[styles.itemPrice, Type.tabular, { color: colors.ink }]}>
                          {formatPrice(paint.sellingPrice)}
                        </Text>
                        <Text style={[Type.caption, { color: colors.tertiary }]}>/ {paint.unit}</Text>
                      </View>
                    </Pressable>
                  </View>
                );
              })}
            </ScrollView>
          </View>
        ) : null}

        {/* Flooring & tiles shelf */}
        {flooringProducts.length > 0 ? (
          <View style={styles.section}>
            <SectionHeading
              title="Flooring & tiles"
              actionLabel="See all"
              onAction={() => {
                haptics.tap();
                router.push({ pathname: '/products', params: { category: 'Flooring' } });
              }}
            />

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.shelfScroll}
              style={styles.bleedHorizontal}
            >
              {flooringProducts.map(floor => {
                const outOfStock = Boolean(branchId && floor.availableQuantity === 0);
                return (
                  <View key={floor._id} style={[styles.shelfCard, { backgroundColor: colors.surface }]}>
                    <PressableScale
                      haptic
                      scaleTo={0.98}
                      onPress={() => router.push(`/product/${floor._id}`)}
                      style={styles.floorTop}
                    >
                      <ProductVisual product={floor} size={44} />
                      <View style={styles.quickAddCorner}>
                        <QuickAddButton
                          variant="floating"
                          size={32}
                          disabled={outOfStock}
                          onPress={() => handleAdd(floor)}
                          accessibilityLabel={`Add ${floor.name} to bag`}
                        />
                      </View>
                    </PressableScale>

                    <Pressable
                      onPress={() => {
                        haptics.tap();
                        router.push(`/product/${floor._id}`);
                      }}
                      style={styles.shelfBody}
                    >
                      <Text style={[styles.itemName, styles.itemNameTwoLine, { color: colors.ink }]} numberOfLines={2}>
                        {shortFloorName(floor.name)}
                      </Text>
                      <View style={styles.priceRow}>
                        <Text style={[styles.itemPrice, Type.tabular, { color: colors.ink }]}>
                          {formatPrice(floor.sellingPrice)}
                        </Text>
                        <Text style={[Type.caption, { color: colors.tertiary }]}>/ {floor.unit}</Text>
                      </View>
                    </Pressable>
                  </View>
                );
              })}
            </ScrollView>
          </View>
        ) : null}

        {/* ScanSpace 3D feature card */}
        <PressableScale
          haptic
          scaleTo={0.99}
          onPress={() => router.push('/scanspace')}
          style={[styles.scanCard, { backgroundColor: colors.surface }]}
        >
          <View style={styles.scanCopy}>
            <Text style={[Type.caption, styles.mediumLabel, { color: colors.muted }]}>ScanSpace 3D</Text>
            <Text style={[Type.title3, { color: colors.ink }]}>
              Preview paints & floors in your room
            </Text>
            <Text style={[Type.footnote, { color: colors.muted }]}>
              Use your iPhone camera to test finishes at real scale
            </Text>
            <View style={[styles.scanButton, { backgroundColor: colors.accent }]}>
              <Text style={[styles.scanBtnText, { color: colors.onAccent }]}>Open ScanSpace</Text>
            </View>
          </View>

          <Image
            source={scanSpaceImage}
            resizeMode="cover"
            style={styles.scanThumb}
            accessibilityLabel="Living room preview with oak flooring and matte paint"
          />
        </PressableScale>

        {/* Inset grouped card — How branch pickup works */}
        <GroupedSection header="How branch pickup works">
          <ListRow sf="bag.badge.plus" icon="bag-add-outline" title="Add items to bag" subtitle="Check live stock at your chosen branch" />
          <ListRow sf="clock.fill" icon="time-outline" title="Pick a pickup time" subtitle="Free 2-hour hold with no account required" />
          <ListRow sf="storefront.fill" icon="storefront-outline" title="Pay at the counter" subtitle="Inspect your order directly in store" />
        </GroupedSection>

        {/* Quiet text sign-off */}
        <View style={styles.signOff}>
          <Text style={[Type.caption, { color: colors.tertiary }]}>Multirays · Makati, QC & BGC</Text>
          <Text style={[Type.caption, Type.tabular, { color: colors.tertiary }]}>© {new Date().getFullYear()}</Text>
        </View>
      </ScrollView>

      <BranchPickerModal
        visible={branchModalOpen}
        selectedBranchId={branchId}
        onSelect={setBranchId}
        onClose={() => setBranchModalOpen(false)}
      />
    </>;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1
  },
  content: {
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.sm,
    paddingBottom: 40,
    gap: Spacing.xl
  },
  topControls: {
    gap: Spacing.sm
  },
  searchBar: {
    height: 40,
    paddingHorizontal: Spacing.md,
    borderRadius: Radii.field,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm
  },
  branchCard: {
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.md,
    borderRadius: Radii.card,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md
  },
  iconCol: {
    width: 20,
    alignItems: 'center',
    justifyContent: 'center'
  },
  branchCopy: {
    flex: 1,
    gap: Spacing.xs
  },
  mediumLabel: {
    fontFamily: Fonts.sansMedium,
    fontWeight: '500'
  },
  branchTrailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs
  },
  activePickup: {
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.md,
    borderRadius: Radii.card,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md
  },
  bleedHorizontal: {
    marginHorizontal: -Spacing.lg
  },
  categoryScroll: {
    paddingHorizontal: Spacing.lg,
    gap: Spacing.md
  },
  catTile: {
    width: 76,
    alignItems: 'center',
    gap: Spacing.sm
  },
  catSquircle: {
    width: 56,
    height: 56,
    borderRadius: Radii.card,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center'
  },
  catLabel: {
    fontFamily: Fonts.sansMedium,
    fontWeight: '500',
    textAlign: 'center'
  },
  promoBanner: {
    height: 156,
    borderRadius: Radii.card,
    borderCurve: 'continuous',
    overflow: 'hidden',
    flexDirection: 'row'
  },
  promoCopy: {
    flex: 1.15,
    padding: Spacing.lg,
    justifyContent: 'space-between'
  },
  promoTag: {
    fontFamily: Fonts.sansMedium,
    fontWeight: '500',
    fontSize: 12,
    lineHeight: 16
  },
  promoTitle: {
    fontFamily: Fonts.sansSemi,
    fontWeight: '600',
    fontSize: 17,
    lineHeight: 22,
    letterSpacing: -0.2
  },
  promoSub: {
    fontFamily: Fonts.sans,
    fontSize: 12,
    lineHeight: 16
  },
  promoButton: {
    alignSelf: 'flex-start',
    height: 36,
    paddingHorizontal: Spacing.md,
    borderRadius: Radii.field,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    marginTop: Spacing.xs
  },
  promoBtnText: {
    fontFamily: Fonts.sansMedium,
    fontWeight: '500',
    fontSize: 13,
    lineHeight: 16
  },
  promoMedia: {
    flex: 0.9,
    height: '100%'
  },
  promoImage: {
    width: '100%',
    height: '100%'
  },
  section: {
    gap: Spacing.md
  },
  productGrid: {
    gap: Spacing.md
  },
  productRow: {
    flexDirection: 'row',
    gap: Spacing.md
  },
  productCard: {
    flex: 1,
    borderRadius: Radii.card,
    borderCurve: 'continuous',
    overflow: 'hidden'
  },
  productCardSpacer: {
    flex: 1
  },
  productStage: {
    width: '100%',
    aspectRatio: 1,
    overflow: 'hidden',
    position: 'relative'
  },
  quickAddCorner: {
    position: 'absolute',
    right: Spacing.sm,
    bottom: Spacing.sm
  },
  productBody: {
    padding: Spacing.md,
    gap: Spacing.xs
  },
  itemName: {
    fontFamily: Fonts.sansMedium,
    fontWeight: '500',
    fontSize: 14,
    lineHeight: 20
  },
  itemNameTwoLine: {
    minHeight: 40
  },
  stockRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs
  },
  stockDot: {
    width: 6,
    height: 6,
    borderRadius: Radii.pill
  },
  priceRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: Spacing.xs,
    marginTop: Spacing.xs
  },
  itemPrice: {
    fontFamily: Fonts.sansSemi,
    fontWeight: '600',
    fontSize: 15,
    lineHeight: 20
  },
  shelfScroll: {
    paddingHorizontal: Spacing.lg,
    gap: Spacing.md
  },
  shelfCard: {
    width: 156,
    borderRadius: Radii.card,
    borderCurve: 'continuous',
    overflow: 'hidden'
  },
  paintTop: {
    width: '100%',
    height: 92,
    position: 'relative'
  },
  sizeTag: {
    position: 'absolute',
    left: Spacing.sm,
    bottom: Spacing.sm,
    paddingHorizontal: Spacing.sm,
    paddingVertical: Spacing.xs,
    borderRadius: 8,
    backgroundColor: 'rgba(20, 19, 17, 0.72)'
  },
  sizeTagText: {
    color: '#FFFFFF',
    fontFamily: Fonts.sansMedium,
    fontWeight: '500',
    fontSize: 11,
    lineHeight: 14
  },
  floorTop: {
    width: '100%',
    height: 92,
    overflow: 'hidden',
    position: 'relative'
  },
  shelfBody: {
    padding: Spacing.md,
    gap: Spacing.xs
  },
  scanCard: {
    padding: Spacing.lg,
    borderRadius: Radii.card,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md
  },
  scanCopy: {
    flex: 1,
    gap: Spacing.sm
  },
  scanButton: {
    alignSelf: 'flex-start',
    marginTop: Spacing.xs,
    height: 36,
    paddingHorizontal: Spacing.lg,
    borderRadius: Radii.field,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center'
  },
  scanBtnText: {
    fontFamily: Fonts.sansMedium,
    fontWeight: '500',
    fontSize: 14,
    lineHeight: 18
  },
  scanThumb: {
    width: 96,
    height: 116,
    borderRadius: Radii.field,
    borderCurve: 'continuous'
  },
  signOff: {
    paddingTop: Spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  }
});
