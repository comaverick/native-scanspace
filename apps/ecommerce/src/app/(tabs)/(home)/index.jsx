import React, { useMemo, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { BranchPickerModal } from '@/components/BranchPickerModal';
import { BrandLogo } from '@/components/BrandLogo';
import { CategoryIcon } from '@/components/CategoryIcon';
import { HeaderActions } from '@/components/HeaderActions';
import { ProductCard, ProductGrid } from '@/components/ProductCard';
import { Icon } from '@/components/ui/Icon';
import { PressableScale } from '@/components/ui/PressableScale';
import { Fonts, Radii, Spacing, Type } from '@/constants/theme';
import { getBranchById, getCatalogForBranch, STORE_PRODUCTS } from '@/data/catalog';
import { usePage } from '@/hooks/use-page';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { useReservationCart } from '@/store/cartStore';
import { computeReservedStockMap, isReservationHeld, useReservationsStore } from '@/store/reservationsStore';

const scanSpaceImage = require('@/assets/store/scanspace-room-feature.webp');

const POPULAR_IDS = ['prod-drill-18v', 'prod-claw-hammer', 'prod-fastener-kit', 'prod-paint-warm-white-4l'];

const CATEGORY_ORDER = ['Power Tools', 'Hand Tools', 'Paint', 'Flooring', 'Fasteners', 'Electrical', 'Plumbing', 'Hardware', 'Safety'];

export default function HomeScreen() {
  const { colors } = useShopTheme();
  const { wide, columns, page } = usePage();
  const branchId = useReservationCart(s => s.branchId);
  const setBranchId = useReservationCart(s => s.setBranchId);
  const reservations = useReservationsStore(s => s.records);

  const [branchModalOpen, setBranchModalOpen] = useState(false);

  const selectedBranch = getBranchById(branchId);
  const activePickup = useMemo(() => reservations.find(isReservationHeld) || null, [reservations]);
  const reservedMap = useMemo(() => computeReservedStockMap(reservations), [reservations]);
  const catalog = useMemo(() => getCatalogForBranch(branchId, reservedMap), [branchId, reservedMap]);

  const popular = useMemo(() => {
    const byId = new Map(catalog.map(p => [p._id, p]));
    const picked = POPULAR_IDS.map(id => byId.get(id)).filter(Boolean);
    return picked.length ? picked : catalog.slice(0, 4);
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

  return <>
      <HeaderActions left={<BrandLogo width={118} />} />

      <ScrollView
        style={[styles.screen, { backgroundColor: colors.background }]}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[styles.content, page]}
        showsVerticalScrollIndicator={false}
      >
        {/* Search field */}
        <PressableScale
          onPress={openSearch}
          scaleTo={0.99}
          accessibilityRole="search"
          accessibilityLabel="Search tools, paint, tiles"
          style={[styles.searchBar, { backgroundColor: colors.fill }]}
        >
          <Icon sf="magnifyingglass" ion="search" size={17} strokeWidth={1.75} color={colors.tertiary} />
          <Text style={[styles.body, { color: colors.tertiary, flex: 1 }]} numberOfLines={1}>
            Search tools, paint, tiles
          </Text>
        </PressableScale>

        {/* Inset grouped: pickup store (and a held pickup) */}
        <View style={[styles.group, { backgroundColor: colors.surface }]}>
          <Pressable
            onPress={() => {
              haptics.tap();
              setBranchModalOpen(true);
            }}
            accessibilityRole="button"
            accessibilityLabel={`Pickup store: ${selectedBranch ? selectedBranch.name : 'choose a branch'}. Change`}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.fill }]}
          >
            <View style={[styles.iconTile, { backgroundColor: colors.accent }]}>
              <Icon sf="mappin.and.ellipse" ion="location" size={17} strokeWidth={1.75} color="#FFFFFF" />
            </View>
            <View style={styles.rowText}>
              <Text style={[styles.body, { color: colors.ink }]} numberOfLines={1}>
                {selectedBranch ? selectedBranch.name : 'Choose a pickup store'}
              </Text>
              <Text style={[styles.footnote, { color: colors.muted }]} numberOfLines={1}>
                Pickup store
              </Text>
            </View>
            <Text style={[styles.body, { color: colors.tertiary }]}>Change</Text>
            <Icon sf="chevron.right" ion="chevron-forward" size={15} strokeWidth={2} color={colors.tertiary} />
          </Pressable>

          {activePickup ? <>
              <View style={[styles.separator, { backgroundColor: colors.line }]} />
              <Pressable
                onPress={() => {
                  haptics.tap();
                  router.push('/reservations');
                }}
                accessibilityRole="button"
                style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.fill }]}
              >
                <View style={[styles.iconTile, { backgroundColor: colors.success }]}>
                  <Icon sf="bag.fill.badge.checkmark" ion="checkmark-circle" size={17} strokeWidth={1.75} color="#FFFFFF" />
                </View>
                <View style={styles.rowText}>
                  <Text style={[styles.body, { color: colors.ink }]} numberOfLines={1}>
                    Pickup ready · {activePickup.reservationNumber}
                  </Text>
                  <Text style={[styles.footnote, { color: colors.muted }]} numberOfLines={1}>
                    {activePickup.branch.name} · Tap for receipt
                  </Text>
                </View>
                <Icon sf="chevron.right" ion="chevron-forward" size={15} strokeWidth={2} color={colors.tertiary} />
              </Pressable>
            </> : null}
        </View>

        {/* Categories */}
        <View style={styles.section}>
          <Text style={[styles.title2, { color: colors.ink }]}>Shop by category</Text>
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
                accessibilityLabel={category}
                style={styles.catTile}
              >
                <View style={[styles.catSquircle, { backgroundColor: colors.surface }]}>
                  <CategoryIcon category={category} size={24} color={colors.link} strokeWidth={1.6} />
                </View>
                <Text style={[styles.footnote, styles.catLabel, { color: colors.ink }]} numberOfLines={1}>
                  {category}
                </Text>
              </PressableScale>
            ))}
          </ScrollView>
        </View>

        {/* ScanSpace: the app's main feature, one clear primary button */}
        <PressableScale
          haptic
          scaleTo={0.99}
          onPress={() => router.push('/scanspace')}
          accessibilityLabel="Open ScanSpace"
          style={[styles.heroCard, wide && styles.heroWide, { backgroundColor: colors.surface }]}
        >
          <Image
            source={scanSpaceImage}
            resizeMode="cover"
            style={[styles.heroImage, wide && styles.heroImageWide]}
            accessibilityLabel="Living room preview with oak flooring and matte paint"
          />
          <View style={[styles.heroBody, wide && styles.heroBodyWide]}>
            <Text style={[styles.eyebrow, { color: colors.link }]}>ScanSpace</Text>
            <Text style={[styles.title2, { color: colors.ink }]}>See paints and floors in your own room</Text>
            <Text style={[styles.subhead, { color: colors.muted }]}>
              Scan a room with your iPhone, then try finishes at real scale.
            </Text>
            <View style={[styles.filledButton, { backgroundColor: colors.accent }]}>
              <Icon sf="viewfinder" ion="scan-outline" size={18} strokeWidth={1.75} color={colors.onAccent} />
              <Text style={[styles.headline, { color: colors.onAccent }]}>Open ScanSpace</Text>
            </View>
          </View>
        </PressableScale>

        {/* Popular products, two columns */}
        <View style={styles.section}>
          <SectionTitle title="Popular products" onSeeAll={() => router.push('/products')} colors={colors} />
          <ProductGrid products={popular} columns={columns === 3 ? 2 : columns} />
        </View>

        {/* Paint & wall colours */}
        {paintProducts.length > 0 ? (
          <View style={styles.section}>
            <SectionTitle
              title="Paint & wall colors"
              subtitle="Try them on your walls in ScanSpace"
              onSeeAll={() => router.push({ pathname: '/products', params: { category: 'Paint' } })}
              colors={colors}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.shelfScroll} style={styles.bleedHorizontal}>
              {paintProducts.map(paint => <ProductCard key={paint._id} product={paint} swatch pictureHeight={112} style={styles.shelfCard} />)}
            </ScrollView>
          </View>
        ) : null}

        {/* Flooring & tiles */}
        {flooringProducts.length > 0 ? (
          <View style={styles.section}>
            <SectionTitle title="Flooring & tiles" onSeeAll={() => router.push({ pathname: '/products', params: { category: 'Flooring' } })} colors={colors} />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.shelfScroll} style={styles.bleedHorizontal}>
              {flooringProducts.map(floor => <ProductCard key={floor._id} product={floor} pictureHeight={112} style={styles.shelfCard} />)}
            </ScrollView>
          </View>
        ) : null}

        {/* Same-day pickup: how it works, then the catalog */}
        <View style={styles.section}>
          <Text style={[styles.title2, { color: colors.ink }]}>Same-day pickup</Text>
          <View style={[styles.group, { backgroundColor: colors.surface }]}>
            {[['bag.badge.plus', 'bag-add-outline', 'Add items to your bag', 'See live stock at your branch'], ['clock.fill', 'time-outline', 'Pick a pickup time', 'Free 2-hour hold, no account needed'], ['storefront.fill', 'storefront-outline', 'Pay at the counter', 'Check your order in store']].map(([sf, ion, title, sub], i) => <React.Fragment key={title}>
                {i > 0 ? <View style={[styles.separator, { backgroundColor: colors.line }]} /> : null}
                <View style={styles.row}>
                  <View style={[styles.iconTile, { backgroundColor: colors.fill }]}>
                    <Icon sf={sf} ion={ion} size={17} strokeWidth={1.75} color={colors.ink} />
                  </View>
                  <View style={styles.rowText}>
                    <Text style={[styles.body, { color: colors.ink }]}>{title}</Text>
                    <Text style={[styles.footnote, { color: colors.muted }]}>{sub}</Text>
                  </View>
                </View>
              </React.Fragment>)}
            <View style={[styles.separator, { backgroundColor: colors.line }]} />
            <Pressable
              onPress={() => {
                haptics.tap();
                router.push('/products');
              }}
              accessibilityRole="button"
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.fill }]}
            >
              <View style={[styles.iconTile, { backgroundColor: colors.accent }]}>
                <Icon sf="square.grid.2x2" ion="grid-outline" size={16} strokeWidth={1.75} color="#FFFFFF" />
              </View>
              <Text style={[styles.body, styles.rowText, { color: colors.link }]}>Browse the catalog</Text>
              <Icon sf="chevron.right" ion="chevron-forward" size={15} strokeWidth={2} color={colors.tertiary} />
            </Pressable>
          </View>
        </View>

        <View style={styles.signOff}>
          <Text style={[styles.footnote, { color: colors.tertiary }]}>Multirays · Makati, QC & BGC</Text>
          <Text style={[styles.footnote, Type.tabular, { color: colors.tertiary }]}>© {new Date().getFullYear()}</Text>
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

/** Section title (Title 2) with a "See all" link (body size, tint colour). */
function SectionTitle({ title, subtitle, onSeeAll, colors }) {
  return <View style={styles.sectionTitleRow}>
      <View style={styles.sectionTitleCopy}>
        <Text style={[styles.title2, { color: colors.ink }]}>{title}</Text>
        {subtitle ? <Text style={[styles.subhead, { color: colors.muted }]}>{subtitle}</Text> : null}
      </View>
      <Pressable
        onPress={() => {
          haptics.tap();
          onSeeAll();
        }}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={`See all ${title}`}
        style={({ pressed }) => [styles.seeAll, pressed && { opacity: 0.5 }]}
      >
        <Text style={[styles.body, { color: colors.link }]}>See all</Text>
      </Pressable>
    </View>;
}

// Apple's type sizes (Large Title 34, Title 2 22, Headline 17 semibold, Body 17, Subhead 15, Footnote 13, Caption 12)
const sansSemi = { fontFamily: Fonts.sansSemi, fontWeight: '600' };
const sansBold = { fontFamily: Fonts.sansBold, fontWeight: '700' };
const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: {
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.sm,
    paddingBottom: 40,
    gap: 28
  },
  title2: { ...sansBold, fontSize: 22, lineHeight: 28, letterSpacing: -0.26 },
  headline: { ...sansSemi, fontSize: 17, lineHeight: 22, letterSpacing: -0.43 },
  body: { fontFamily: Fonts.sans, fontSize: 17, lineHeight: 22, letterSpacing: -0.43 },
  subhead: { fontFamily: Fonts.sans, fontSize: 15, lineHeight: 20, letterSpacing: -0.23 },
  footnote: { fontFamily: Fonts.sans, fontSize: 13, lineHeight: 18, letterSpacing: -0.08 },
  caption: { fontFamily: Fonts.sans, fontSize: 12, lineHeight: 16 },
  eyebrow: { ...sansSemi, fontSize: 15, lineHeight: 20, letterSpacing: -0.23 },
  searchBar: {
    height: 44,
    paddingHorizontal: 16,
    borderRadius: 22,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: -12
  },
  group: {
    borderRadius: Radii.card,
    borderCurve: 'continuous',
    overflow: 'hidden'
  },
  row: {
    minHeight: 60,
    paddingHorizontal: 16,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12
  },
  rowText: { flex: 1, gap: 2 },
  iconTile: {
    width: 30,
    height: 30,
    borderRadius: 10,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center'
  },
  separator: { height: StyleSheet.hairlineWidth, marginLeft: 58 },
  section: { gap: 12 },
  sectionTitleRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 12 },
  sectionTitleCopy: { flex: 1, gap: 2 },
  seeAll: { minHeight: 44, justifyContent: 'flex-end', paddingBottom: 3 },
  bleedHorizontal: { marginHorizontal: -Spacing.lg },
  categoryScroll: { paddingHorizontal: 10, gap: 12 },
  catTile: { width: 76, alignItems: 'center', gap: 8 },
  catSquircle: {
    width: 64,
    height: 64,
    borderRadius: 20,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center'
  },
  catLabel: { textAlign: 'center' },
  heroCard: {
    borderRadius: Radii.card,
    borderCurve: 'continuous',
    overflow: 'hidden'
  },
  heroImage: { width: '100%', height: 184 },
  heroBody: { padding: 16, gap: 6 },
  heroWide: { flexDirection: 'row' },
  heroImageWide: { width: '56%', height: 320 },
  heroBodyWide: { flex: 1, padding: 32, justifyContent: 'center' },
  filledButton: {
    marginTop: 10,
    height: 52,
    borderRadius: 26,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8
  },
  shelfScroll: { paddingHorizontal: Spacing.lg, gap: 12 },
  shelfCard: { width: 172 },
  signOff: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4 }
});
