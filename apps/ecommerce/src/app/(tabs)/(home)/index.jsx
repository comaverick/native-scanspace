import React, { useMemo, useState } from 'react';
import { Image, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { BranchLine } from '@/components/BranchLine';
import { BranchPickerModal } from '@/components/BranchPickerModal';
import { BrandLogo } from '@/components/BrandLogo';
import { HeaderActions } from '@/components/HeaderActions';
import { PaintedRoom } from '@/components/PaintedRoom';
import { ProductCard, ProductGrid } from '@/components/ProductCard';
import { CategoryVisual } from '@/components/ProductVisual';
import { SearchField } from '@/components/SearchField';
import { Button } from '@/components/ui/Button';
import { Fade } from '@/components/ui/Fade';
import { SectionHeading } from '@/components/ui/Grouped';
import { Icon } from '@/components/ui/Icon';
import { PressableScale } from '@/components/ui/PressableScale';
import { Radii, Type } from '@/constants/theme';
import { distinctPaints, formatPrice, getCatalogForBranch, splitName, STORE_PRODUCTS } from '@/data/catalog';
import { usePage } from '@/hooks/use-page';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { formatPickupTime } from '@/lib/pickupSchedule';
import { useReservationCart } from '@/store/cartStore';
import { computeReservedStockMap, isReservationHeld, useReservationsStore } from '@/store/reservationsStore';

const TOOLS = { light: require('@/assets/store/hardware-hero-minimal.webp'), dark: require('@/assets/store/hardware-hero-dark.webp') };
const TOOLS_LABEL = 'Cordless drill, hammer, paint roller and screws on a workbench';
const HEADLINE = 'Held for you, paid at the counter';

const POPULAR_IDS = ['prod-drill-18v', 'prod-claw-hammer', 'prod-fastener-kit', 'prod-paint-warm-white-4l'];
const CATEGORY_ORDER = ['Power Tools', 'Hand Tools', 'Paint', 'Flooring', 'Fasteners', 'Electrical', 'Plumbing', 'Hardware', 'Safety'];
const STEPS = [
  ['bag', 'bag-outline', 'Fill your bag', 'See what each branch has in stock'],
  ['clock', 'time-outline', 'Pick a pickup time', 'We hold it until two hours after'],
  ['storefront', 'storefront-outline', 'Pay at the counter', 'Check your order in the store first']
];

export default function HomeScreen() {
  const { colors, scheme } = useShopTheme();
  const { width, wide, desktop, side, page } = usePage();
  const branchId = useReservationCart(s => s.branchId);
  const setBranchId = useReservationCart(s => s.setBranchId);
  const reservations = useReservationsStore(s => s.records);
  const [choosingBranch, setChoosingBranch] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  const pickup = useMemo(() => reservations.find(isReservationHeld) || null, [reservations]);
  const catalog = useMemo(() => getCatalogForBranch(branchId, computeReservedStockMap(reservations)), [branchId, reservations]);
  const popular = useMemo(() => {
    const picked = POPULAR_IDS.map(id => catalog.find(p => p._id === id)).filter(Boolean);
    return picked.length ? picked : catalog.slice(0, 4);
  }, [catalog]);
  const paints = useMemo(() => distinctPaints(catalog), [catalog]);
  const floors = useMemo(() => catalog.filter(p => p.category === 'Flooring').slice(0, 4), [catalog]);
  const categories = useMemo(() => {
    const existing = new Set(STORE_PRODUCTS.map(p => p.category || 'Other'));
    return [...CATEGORY_ORDER.filter(c => existing.delete(c)), ...existing];
  }, []);

  const showCategory = category => router.push({ pathname: '/products', params: { category } });
  function openSearch() {
    haptics.tap();
    router.push({ pathname: '/products', params: { focusSearch: String(Date.now()) } });
  }
  // A row that runs off the side of a phone, and stands in full on a wide window
  const shelf = (items, gap, bottom = 0) => wide
    ? <View style={[styles.shelf, { gap }]}>{items}</View>
    : <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -side }} contentContainerStyle={{ paddingHorizontal: side, paddingBottom: bottom, gap }}>{items}</ScrollView>;

  const search = <View style={styles.search}>
      <SearchField onPress={openSearch} />
      <BranchLine branchId={branchId} onPress={() => setChoosingBranch(true)} />
    </View>;

  return <>
      <HeaderActions left={<BrandLogo width={118} />} ground={desktop ? undefined : colors.bench} scrolled={scrolled} />

      <ScrollView
        style={{ backgroundColor: colors.background }}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={32}
        onScroll={Platform.OS === 'web' ? event => setScrolled(event.nativeEvent.contentOffset.y > 16) : undefined}
      >
        {wide ? <View style={[page, styles.wideHero]}>
            <View style={[styles.panel, { backgroundColor: colors.benchWide }]}>
              <Image source={TOOLS[scheme]} style={styles.panelTools} accessibilityLabel={TOOLS_LABEL} />
              <Fade color={colors.benchWide} way="right" style={styles.panelFade} />
              <View style={styles.panelCopy}>
                <Text accessibilityRole="header" style={[Type.display, { color: colors.ink }]}>{HEADLINE}</Text>
                {search}
              </View>
            </View>
          </View> : <PhoneHero width={width} colors={colors} photo={TOOLS[scheme]} />}

        <View style={[page, styles.sections, !wide && styles.underHero, wide && styles.wideSections]}>
          {wide ? null : search}

          {pickup ? <PressableScale haptic scaleTo={0.99} onPress={() => router.push('/reservations')} accessibilityRole="button" style={[styles.pickup, { backgroundColor: colors.surface }]}>
              <View style={[styles.pickupMark, { backgroundColor: pickup.status === 'READY_FOR_PICKUP' ? colors.success : colors.tool }]} />
              <View style={styles.pickupCopy}>
                <Text style={[Type.headline, { color: colors.ink }]} numberOfLines={1}>{pickup.status === 'READY_FOR_PICKUP' ? 'Ready for pickup' : `Reserved for ${formatPickupTime(pickup.pickupAt)}`}</Text>
                <Text style={[Type.footnote, { color: colors.muted }]} numberOfLines={1}>{pickup.reservationNumber}, {pickup.branch.name}</Text>
              </View>
              <Icon sf="chevron.right" ion="chevron-forward" size={18} strokeWidth={1.7} color={colors.muted} />
            </PressableScale> : null}

          {shelf(categories.map(category => <PressableScale key={category} haptic scaleTo={0.97} onPress={() => showCategory(category)} accessibilityRole="button" accessibilityLabel={category} style={wide ? styles.shelfItem : styles.category}>
              <View style={styles.categoryPicture}><CategoryVisual category={category} icon={36} /></View>
              <Text style={[styles.categoryName, { color: colors.ink }]} numberOfLines={1}>{category}</Text>
            </PressableScale>), 12)}

          <View style={styles.section}>
            <SectionHeading title="Popular" actionLabel="See all" onAction={() => router.push('/products')} />
            <ProductGrid products={popular} columns={wide ? 4 : 2} />
          </View>

          {paints.length > 0 ? <View style={styles.section}>
              <SectionHeading title="Paint colours" actionLabel="See all" onAction={() => showCategory('Paint')} />
              {shelf(paints.map(paint => <PressableScale key={paint._id} haptic scaleTo={0.97} onPress={() => router.push(`/product/${paint._id}`)} accessibilityRole="button" accessibilityLabel={paint.name} style={[styles.chip, wide && styles.shelfItem, { backgroundColor: colors.surface }]}>
                  <View style={[styles.chipColor, { backgroundColor: paint.scanSpace.color, borderBottomColor: colors.line }]} />
                  <View style={styles.chipCopy}>
                    <Text style={[styles.chipName, { color: colors.ink }]} numberOfLines={2}>{splitName(paint.name).title.replace(/ Interior( Latex)? Paint$/, '')}</Text>
                    <Text style={[Type.footnote, { color: colors.muted }]}>{formatPrice(paint.sellingPrice)}</Text>
                  </View>
                </PressableScale>), 8, 4)}
            </View> : null}

          {floors.length > 0 ? <View style={styles.section}>
              <SectionHeading title="Floors and tiles" actionLabel="See all" onAction={() => showCategory('Flooring')} />
              {shelf(floors.map(floor => <ProductCard key={floor._id} product={floor} style={wide ? styles.shelfItem : styles.floor} />), 12, 4)}
            </View> : null}

          <View style={[styles.room, wide && styles.roomWide, { backgroundColor: colors.surface }]}>
            <PaintedRoom color="#A0AFA4" label="Living room with a sage green wall" lift={wide ? 6 : 14} style={wide ? styles.roomPictureWide : styles.roomPicture} />
            <View style={[styles.roomCopy, wide && styles.roomCopyWide]}>
              <Text style={[wide ? Type.title1 : Type.title2, { color: colors.ink }]}>See a colour on your own wall</Text>
              <Text style={[Type.body, { color: colors.muted }]}>Scan the room with your iPhone and paint it before you buy</Text>
              <Button title="Open ScanSpace" sf="viewfinder" icon="scan-outline" onPress={() => router.push('/scanspace')} style={[styles.roomButton, wide && styles.roomButtonWide]} />
            </View>
          </View>

          <View style={styles.section}>
            <SectionHeading title="How pickup works" />
            <View style={wide ? styles.stepsWide : styles.steps}>
              {STEPS.map(([sf, icon, title, text]) => <View key={title} style={[styles.step, wide && styles.shelfItem]}>
                  <Icon sf={sf} ion={icon} size={24} strokeWidth={1.5} color={colors.link} />
                  <View style={styles.stepCopy}>
                    <Text style={[Type.headline, { color: colors.ink }]}>{title}</Text>
                    <Text style={[Type.subhead, { color: colors.muted }]}>{text}</Text>
                  </View>
                </View>)}
            </View>
          </View>
        </View>
      </ScrollView>

      <BranchPickerModal visible={choosingBranch} selectedBranchId={branchId} onSelect={setBranchId} onClose={() => setChoosingBranch(false)} />
    </>;
}

/** The tools on their bench. The bench's colour goes on above the page, behind the phone's own top bar. */
function PhoneHero({ width, colors, photo }) {
  const photoWidth = Math.max(474, width * 1.215);
  const photoHeight = photoWidth / 1.5;
  const bar = Platform.OS === 'web' ? 64 : 0;
  return <View style={{ height: bar + 44 + photoHeight, backgroundColor: colors.bench }}>
      <View style={[styles.above, { backgroundColor: colors.bench }]} />
      <View style={styles.frame}>
        <Image source={photo} style={{ position: 'absolute', right: -20, bottom: 0, width: photoWidth, height: photoHeight }} accessibilityLabel={TOOLS_LABEL} />
        <Fade color={colors.bench} style={[styles.across, { top: bar + 43, height: 44 }]} />
        <Fade color={colors.background} way="up" style={[styles.across, { bottom: -1, height: 72 }]} />
      </View>
      <Text accessibilityRole="header" maxFontSizeMultiplier={1.2} style={[Type.largeTitle, styles.headline, { marginTop: bar + 12, color: colors.ink }]}>{HEADLINE}</Text>
    </View>;
}

const styles = StyleSheet.create({
  content: { flexGrow: 1 },
  above: { position: 'absolute', left: 0, right: 0, top: -600, height: 601 },
  frame: { ...StyleSheet.absoluteFill, overflow: 'hidden' },
  across: { left: 0, right: 0 },
  headline: { paddingHorizontal: 16, maxWidth: 324 },
  wideHero: { paddingTop: 8, paddingBottom: 0 },
  panel: { height: 400, borderRadius: Radii.panel, borderCurve: 'continuous', overflow: 'hidden', justifyContent: 'center' },
  panelTools: { position: 'absolute', right: 0, top: -64, width: 750, height: 500 },
  panelFade: { right: 560, top: 0, bottom: 0, width: 191 },
  panelCopy: { width: '46%', minWidth: 320, maxWidth: 480, paddingLeft: 40, gap: 28 },
  search: { gap: 4 },
  sections: { gap: 32 },
  wideSections: { gap: 56, paddingTop: 32 },
  underHero: { marginTop: -20, paddingBottom: Platform.OS === 'web' ? 112 : 40 },
  pickup: { minHeight: 72, marginVertical: -8, paddingVertical: 12, paddingRight: 16, borderRadius: Radii.card, borderCurve: 'continuous', overflow: 'hidden', flexDirection: 'row', alignItems: 'center', gap: 16 },
  pickupMark: { alignSelf: 'stretch', marginVertical: -12, width: 6 },
  pickupCopy: { flex: 1, gap: 2 },
  section: { gap: 16 },
  shelf: { flexDirection: 'row' },
  shelfItem: { flex: 1, width: undefined },
  category: { width: 104 },
  categoryPicture: { width: '100%', aspectRatio: 1, borderRadius: Radii.card, borderCurve: 'continuous', overflow: 'hidden' },
  categoryName: { ...Type.subhead, ...Type.medium, marginTop: 8 },
  chip: { width: 120, borderRadius: Radii.cardSm, borderCurve: 'continuous', overflow: 'hidden', boxShadow: '0 1px 2px rgba(0, 0, 0, 0.08)' },
  chipColor: { height: 120, borderBottomWidth: 1 },
  chipCopy: { flex: 1, justifyContent: 'space-between', paddingHorizontal: 12, paddingTop: 10, paddingBottom: 12, gap: 2 },
  chipName: { ...Type.subhead, ...Type.semi },
  floor: { width: 172 },
  room: { borderRadius: Radii.panel, borderCurve: 'continuous', overflow: 'hidden' },
  roomWide: { flexDirection: 'row' },
  roomPicture: { width: '100%', height: 220 },
  roomPictureWide: { width: '58%', height: 380 },
  roomCopy: { padding: 16, gap: 8 },
  roomCopyWide: { flex: 1, padding: 40, justifyContent: 'center' },
  roomButton: { marginTop: 8 },
  roomButtonWide: { marginTop: 16, alignSelf: 'flex-start' },
  steps: { gap: 20 },
  stepsWide: { flexDirection: 'row', gap: 24 },
  step: { flexDirection: 'row', gap: 16 },
  stepCopy: { flex: 1, gap: 2 }
});
