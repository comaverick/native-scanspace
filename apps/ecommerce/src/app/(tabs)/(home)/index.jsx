import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { router, useIsFocused } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import Animated, { Easing, useAnimatedReaction, useAnimatedScrollHandler, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { BranchLine } from '@/components/BranchLine';
import { BranchPickerModal } from '@/components/BranchPickerModal';
import { BrandLogo, BrandMark } from '@/components/BrandLogo';
import { HeaderActions } from '@/components/HeaderActions';
import { Appear, Arrive, ArrivePage, Fill, Lit, Piece, RisingLine, Turn } from '@/components/home/Arrive';
import { Bench, OPENING, placeBench } from '@/components/home/Bench';
import { ScanRoom } from '@/components/home/ScanRoom';
import { ProductCard } from '@/components/ProductCard';
import { SearchField } from '@/components/SearchField';
import { hasLiquidGlass } from '@/components/ui/GlassSurface';
import { Icon } from '@/components/ui/Icon';
import { Swap } from '@/components/ui/Moves';
import { PressableScale } from '@/components/ui/PressableScale';
import { Radii, Type } from '@/constants/theme';
import { distinctPaints, formatPrice, getCatalogForBranch, paintName, STORE_PRODUCTS } from '@/data/catalog';
import { useCartCount } from '@/hooks/use-counts';
import { usePage } from '@/hooks/use-page';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { formatPickupTime } from '@/lib/pickupSchedule';
import { part, settle, useWheelGlide } from '@/lib/scroll';
import { useReservationCart } from '@/store/cartStore';
import { computeReservedStockMap, isReservationHeld, useReservationsStore } from '@/store/reservationsStore';

const ON_THE_BENCH = ['prod-drill-18v', 'prod-claw-hammer', 'prod-fastener-kit', 'prod-paint-sage-4l'];
const DEPARTMENTS = [
  ['Power Tools', require('@/assets/store/product-drill.webp')],
  ['Hand Tools', require('@/assets/store/product-hammer.webp')],
  ['Paint', require('@/assets/store/product-paint.webp')],
  ['Fasteners', require('@/assets/store/product-fasteners.webp')]
];
// the colours that stand first in the row of paints
const FIRST_PAINTS = ['#d9b09a', '#a0afa4', '#b3c0c7', '#e5d3a4', '#53665b'];

const web = Platform.OS === 'web';
const ios = Platform.OS === 'ios';

export default function HomeScreen() {
  const { colors, isDark } = useShopTheme();
  const window = useWindowDimensions();
  const { wide: roomy, gutter, page } = usePage();
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  const calm = useReducedMotion();
  const branchId = useReservationCart(s => s.branchId);
  const setBranchId = useReservationCart(s => s.setBranchId);
  const reservations = useReservationsStore(s => s.records);
  // (the phone's opening screen goes away when these have been read)
  const awake = useReservationsStore(s => s.hydrated);
  const inBag = useCartCount();
  const [stage, setStage] = useState({ width: window.width, height: window.height });
  const [branchOpen, setBranchOpen] = useState(false);
  const [picturesIn, setPicturesIn] = useState(false);
  // what the bar at the top has to know: has the page moved, and is the search gone
  const [bar, setBar] = useState(0);
  const scrolled = bar % 2 === 1;
  const docked = bar > 1;

  const pickup = useMemo(() => reservations.find(isReservationHeld) || null, [reservations]);
  const { bench, paints, departments } = useMemo(() => {
    const catalog = getCatalogForBranch(branchId, computeReservedStockMap(reservations));
    const place = paint => (FIRST_PAINTS.indexOf(paint.scanSpace.color.toLowerCase()) + 100) % 100;
    return {
      bench: ON_THE_BENCH.map(id => catalog.find(p => p._id === id)).filter(Boolean),
      paints: distinctPaints(catalog).sort((a, b) => place(a) - place(b)),
      departments: new Set(STORE_PRODUCTS.map(p => p.category || 'Other')).size
    };
  }, [branchId, reservations]);
  const sold = name => STORE_PRODUCTS.filter(p => p.category === name).length;

  const { width, height } = stage;
  const wide = roomy && width >= 760;
  const place = placeBench(width, height, wide, web ? wide ? 72 : 0 : insets.top + (wide ? 50 : 0));
  const sayWidth = wide ? Math.min(520, width * 0.46) : width - 32;
  const headline = wide ? Math.min(56, sayWidth * 0.107) : Math.min(38, width * 0.0974);

  const scrollRef = useRef(null);
  useWheelGlide(scrollRef, calm);
  const scroll = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler(event => {
    scroll.set(event.contentOffset.y);
  });
  // Two clocks in ms, each run once: the words come at once, the bench when its pictures are there, and then the page below.
  const said = useSharedValue(calm ? OPENING : 0);
  const opened = useSharedValue(calm ? OPENING : 0);
  const open = useSharedValue(calm ? 1 : 0);
  useEffect(() => {
    if (!awake || calm) return;
    said.set(withTiming(OPENING, { duration: OPENING, easing: Easing.linear }));
    open.set(withDelay(550, withTiming(1, { duration: 0 })));
  }, [awake, calm, said, open]);
  useEffect(() => {
    if (!awake || calm) return;
    const begin = () => opened.set(withTiming(OPENING, { duration: OPENING, easing: Easing.linear }));
    if (picturesIn) {
      begin();
      return;
    }
    // (a slow line: rather an empty bench for a moment than none at all)
    const timer = setTimeout(begin, 2500);
    return () => clearTimeout(timer);
  }, [awake, calm, picturesIn, opened]);

  const searchAt = useSharedValue(height);
  const heroEnd = useSharedValue(height);
  useAnimatedReaction(() => {
    const y = scroll.get();
    // (by day the bar's dark signs would be lost on the dark tools, so it gets its ground at once)
    return (y > (wide || !isDark ? 24 : place.end - 58) ? 1 : 0) + (y > searchAt.get() - place.top + (web ? -14 : 20) ? 2 : 0);
  }, (now, before) => {
    if (now !== before) scheduleOnRN(setBar, now);
  });
  const searchIn = useAnimatedStyle(() => ({ opacity: part(said.get(), 400, 900), transform: [{ translateY: (1 - settle(said.get(), 400, 1400)) * 28 }] }));
  // the field goes away as it reaches the bar, where its sign takes over
  const searchOut = useAnimatedStyle(() => {
    const gone = wide && web ? 0 : part(scroll.get(), searchAt.get() - place.top + (web ? -62 : -32), searchAt.get() - place.top + (web ? -6 : 24));
    return { opacity: 1 - gone, transform: [{ scale: 1 - 0.06 * gone }] };
  });
  const branchIn = useAnimatedStyle(() => ({ opacity: part(said.get(), 500, 1000), transform: [{ translateY: (1 - settle(said.get(), 500, 1500)) * 28 }] }));

  function openSearch() {
    haptics.tap();
    router.push({ pathname: '/products', params: { focusSearch: String(Date.now()) } });
  }
  const seeAll = category => router.push(category ? { pathname: '/products', params: { category } } : '/products');

  const line = [Type.largeTitle, { color: colors.ink, fontSize: headline, lineHeight: Math.round(headline * 1.05), letterSpacing: headline * -0.025 }];
  const heading = (title, action, onAction) => <Arrive style={styles.heading}>
      <View style={styles.grow}><RisingLine accessibilityRole="header" style={[wide ? styles.titleWide : Type.title2, { color: colors.ink }]}>{title}</RisingLine></View>
      <Appear wait={300}>
        <Pressable onPress={onAction} accessibilityRole="button" accessibilityLabel={`${title}: ${action.toLowerCase()}`} style={({ pressed, hovered }) => [styles.action, { opacity: pressed || hovered ? 0.6 : 1 }]}>
          <Text style={[Type.subhead, Type.medium, { color: colors.link }]}>{action}</Text>
        </Pressable>
      </Appear>
    </Arrive>;
  // side by side on a wide window, and a row to swipe on a phone
  const row = (children, each) => <Arrive>
      {wide ? <View style={styles.row}>{children.map((child, i) => <Piece key={child.key} order={i} style={styles.cell}>{child}</Piece>)}</View>
        : <ScrollView horizontal showsHorizontalScrollIndicator={false} snapToInterval={each + 12} decelerationRate="fast" style={styles.swipe} contentContainerStyle={styles.swiped}>
            {children.map((child, i) => <Piece key={child.key} order={Math.min(i, 3)} style={{ width: each }}>{child}</Piece>)}
          </ScrollView>}
    </Arrive>;
  const department = ([name, photo], order) => <Piece key={name} order={order} style={styles.cell}>
      <PressableScale haptic onPress={() => seeAll(name)} accessibilityRole="button" accessibilityLabel={`${name}, ${sold(name)} products`} style={[styles.department, wide && styles.departmentWide, { backgroundColor: colors.surface }]}>
        <Turn order={order} style={[styles.corner, wide && styles.cornerWide]}><Image source={photo} fadeDuration={0} style={styles.fill} /></Turn>
        <Text style={[Type.headline, { color: colors.ink }]}>{name}</Text>
        <Text style={[Type.footnote, { color: colors.muted }]}>{sold(name)}</Text>
      </PressableScale>
    </Piece>;

  const logo = web && !wide ? <View style={styles.docking}>
      <BrandMark size={32} />
      <Swap id={docked ? 'search' : 'name'} by={docked ? 14 : -10} style={styles.grow}>
        {docked ? <SearchField hint="Search" onPress={openSearch} style={styles.dock} /> : <Text style={[styles.word, { color: colors.ink }]}>Multirays</Text>}
      </Swap>
    </View> : <BrandLogo width={126} />;
  // the strip with the bag that iOS 26 puts above the tab bar
  const strip = hasLiquidGlass && inBag > 0 ? 60 : 0;

  return <View style={[styles.grow, { backgroundColor: colors.background }]} onLayout={event => {
      const { width: w, height: h } = event.nativeEvent.layout;
      if (w > 0 && (w !== width || h !== height)) setStage({ width: w, height: h });
    }}>
      <HeaderActions left={logo} over scrolled={scrolled} onSearch={web ? undefined : openSearch} searching={docked} />
      {focused ? <StatusBar style={isDark ? 'light' : 'dark'} /> : null}

      <Animated.ScrollView ref={scrollRef} contentInsetAdjustmentBehavior="never" showsVerticalScrollIndicator={false} scrollEventThrottle={1} onScroll={onScroll}>
          <View onLayout={event => heroEnd.set(event.nativeEvent.layout.height)}>
            {/* what shows above the page when it is pulled down */}
            <View style={[styles.above, { backgroundColor: colors.background }]} />
            <Bench width={width} wide={wide} place={place} scroll={scroll} opened={opened} calm={calm} onReady={() => setPicturesIn(true)} />
            <View style={wide ? { minHeight: place.end + 40, paddingTop: place.top + Math.max(24, 298 * place.k - 170), paddingBottom: 24, marginLeft: gutter, width: sayWidth } : { paddingTop: place.end + 8, paddingBottom: 28, marginHorizontal: 16 }}>
              <View accessible accessibilityRole="header" accessibilityLabel="Reserve tonight, pick it up tomorrow">
                <RisingLine clock={said} wait={100} maxFontSizeMultiplier={1} style={line}>Reserve tonight,</RisingLine>
                <RisingLine clock={said} wait={220} maxFontSizeMultiplier={1} style={line}>pick it up tomorrow</RisingLine>
              </View>
              <Animated.View style={[styles.search, wide && styles.searchWide, searchIn]} onLayout={event => searchAt.set(event.nativeEvent.layout.y)}>
                <Animated.View style={searchOut}><SearchField onPress={openSearch} /></Animated.View>
                {pickup ? <PressableScale haptic scaleTo={0.99} onPress={() => router.push('/reservations')} accessibilityRole="button" style={[styles.pickup, { backgroundColor: colors.surface }]}>
                    <View style={styles.grow}>
                      <Text style={[Type.headline, { color: pickup.status === 'READY_FOR_PICKUP' ? colors.success : colors.ink }]} numberOfLines={1}>{pickup.status === 'READY_FOR_PICKUP' ? 'Ready for pickup' : `Reserved for ${formatPickupTime(pickup.pickupAt)}`}</Text>
                      <Text style={[Type.footnote, { color: colors.muted }]} numberOfLines={1}>{pickup.reservationNumber}, {pickup.branch.name}</Text>
                    </View>
                    <Icon sf="chevron.right" ion="chevron-forward" size={18} strokeWidth={1.7} color={colors.muted} />
                  </PressableScale> : null}
              </Animated.View>
              <Animated.View style={branchIn}><BranchLine branchId={branchId} onPress={() => setBranchOpen(true)} /></Animated.View>
            </View>
          </View>

        <ArrivePage value={{ scroll, height, top: heroEnd, open, calm }}>
          <View style={[page, styles.sections, !web && { paddingBottom: (ios ? insets.bottom + 49 : 0) + strip + 40 }]}>
            {heading('On the bench', 'See all', () => seeAll())}
            {row(bench.map((product, i) => <ProductCard key={product._id} product={product} big wrap={picture => <Lit order={i}>{picture}</Lit>} style={styles.grow} />), Math.min(288, width * 0.74))}

            <View style={wide ? styles.gapWide : styles.gap} />
            <ScanRoom paints={paints.slice(0, 5)} width={wide ? Math.min(620, (width - gutter * 2) * 0.56) : width - 32} wide={wide} />

            <View style={wide ? styles.gapWide : styles.gap} />
            {heading('Departments', `All ${departments}`, () => seeAll())}
            {(wide ? [DEPARTMENTS] : [DEPARTMENTS.slice(0, 2), DEPARTMENTS.slice(2)]).map(some => <Arrive key={some[0][0]} style={styles.row}>{some.map(department)}</Arrive>)}

            <View style={wide ? styles.gapWide : styles.gap} />
            {heading('Paint, by the can', `All ${sold('Paint')}`, () => seeAll('Paint'))}
            {row(paints.slice(0, wide ? 5 : undefined).map((paint, i) => <PressableScale key={paint._id} haptic onPress={() => router.push(`/product/${paint._id}`)} accessibilityRole="button" accessibilityLabel={`${paintName(paint)}, ${formatPrice(paint.sellingPrice)}`}>
                <View style={[styles.can, wide && styles.canWide, { backgroundColor: colors.surface }]}><Fill order={Math.min(i, 4)} color={paint.scanSpace.color} height={wide ? 170 : 132} /></View>
                <Text style={[Type.subhead, Type.medium, { color: colors.ink }]} numberOfLines={2}>{paintName(paint)}</Text>
                <Text style={[Type.subhead, { color: colors.muted }]}>{formatPrice(paint.sellingPrice)}</Text>
              </PressableScale>), 132)}

          </View>
        </ArrivePage>
      </Animated.ScrollView>

      <BranchPickerModal visible={branchOpen} selectedBranchId={branchId} allowEmpty onSelect={setBranchId} onClose={() => setBranchOpen(false)} />
    </View>;
}

const styles = StyleSheet.create({
  grow: { flex: 1 },
  fill: { width: '100%', height: '100%' },
  above: { position: 'absolute', left: 0, right: 0, top: -600, height: 600 },
  search: { marginTop: 24, gap: 8 },
  searchWide: { maxWidth: 420, marginTop: 28 },
  pickup: { minHeight: 64, paddingVertical: 12, paddingHorizontal: 16, borderRadius: Radii.field, borderCurve: 'continuous', flexDirection: 'row', alignItems: 'center', gap: 16 },
  docking: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  dock: { height: 44, paddingHorizontal: 14 },
  word: { ...Type.title3, lineHeight: 44 },
  sections: { gap: 12 },
  gap: { height: 20 },
  gapWide: { height: 56 },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  // as tall as a finger needs, without moving the heading apart
  action: { minHeight: 44, minWidth: 44, marginVertical: -8, alignItems: 'flex-end', justifyContent: 'center' },
  titleWide: { ...Type.title1, lineHeight: 36 },
  row: { flexDirection: 'row', gap: 12 },
  cell: { flex: 1 },
  swipe: { marginHorizontal: -16 },
  swiped: { paddingHorizontal: 16, gap: 12 },
  department: { height: 128, borderRadius: 16, borderCurve: 'continuous', paddingHorizontal: 16, paddingTop: 14, overflow: 'hidden' },
  departmentWide: { height: 170 },
  corner: { position: 'absolute', right: -12, bottom: -18, width: 104, height: 104 },
  cornerWide: { width: 150, height: 150 },
  can: { height: 132, borderRadius: 16, borderCurve: 'continuous', overflow: 'hidden', marginBottom: 10 },
  canWide: { height: 170 }
});
