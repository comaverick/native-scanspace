import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { BranchLine } from '@/components/BranchLine';
import { BranchPickerModal } from '@/components/BranchPickerModal';
import { HeaderActions } from '@/components/HeaderActions';
import { PageTitle } from '@/components/PageTitle';
import { ProductGrid } from '@/components/ProductCard';
import { SearchField } from '@/components/SearchField';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/Grouped';
import { Slide, Swap } from '@/components/ui/Moves';
import { Radii, Type } from '@/constants/theme';
import { getCatalogForBranch, STORE_PRODUCTS } from '@/data/catalog';
import { usePage } from '@/hooks/use-page';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { searchProducts } from '@/lib/productSearch';
import { useReservationCart } from '@/store/cartStore';
import { computeReservedStockMap, useReservationsStore } from '@/store/reservationsStore';

// the row of categories fades at the right edge, so it is clear that there are more
const FADE = Platform.OS === 'web' ? { maskImage: 'linear-gradient(to right, #000 calc(100% - 44px), transparent)' } : null;

export default function ProductsScreen() {
  const params = useLocalSearchParams();
  const {
    colors
  } = useShopTheme();
  const { columns, desktop, side, page } = usePage();
  const searchRef = useRef(null);
  const webSearchRef = useRef(null);
  const tabsRef = useRef(null);

  const branchId = useReservationCart(s => s.branchId);
  const setBranchId = useReservationCart(s => s.setBranchId);
  const reservations = useReservationsStore(s => s.records);

  const [activeCategory, setActiveCategory] = useState(typeof params.category === 'string' && params.category ? params.category : 'All');
  const [query, setQuery] = useState(typeof params.search === 'string' ? params.search : '');
  const [branchModalOpen, setBranchModalOpen] = useState(false);
  // where each category stands in its row, once that is known
  const [places, setPlaces] = useState({});
  const place = places[activeCategory]?.x;
  const shown = useRef(false);
  useEffect(() => {
    // A category chosen on Home may stand outside the row
    if (place === undefined) return;
    tabsRef.current?.scrollTo({ x: Math.max(0, place - side - 56), animated: shown.current });
    shown.current = true;
  }, [place, side]);

  const [syncedParamKey, setSyncedParamKey] = useState(`${params.category ?? ''}|${params.search ?? ''}`);
  const incomingParamKey = `${params.category ?? ''}|${params.search ?? ''}`;
  if (incomingParamKey !== syncedParamKey) {
    setSyncedParamKey(incomingParamKey);
    if (typeof params.category === 'string') {
      setActiveCategory(params.category || 'All');
    }
    if (typeof params.search === 'string') {
      setQuery(params.search);
    }
  }

  useEffect(() => {
    if (!params.focusSearch) return;
    const timer = setTimeout(() => {
      if (Platform.OS === 'web') {
        webSearchRef.current?.focus?.();
      } else {
        searchRef.current?.focus?.();
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [params.focusSearch]);

  const reservedMap = useMemo(() => computeReservedStockMap(reservations), [reservations]);
  const products = useMemo(() => getCatalogForBranch(branchId, reservedMap), [branchId, reservedMap]);
  const categories = useMemo(() => [...new Set(STORE_PRODUCTS.map(p => p.category || 'Other'))].sort((a, b) => a.localeCompare(b)), []);

  const found = useMemo(() => searchProducts(products, query), [products, query]);
  const visibleProducts = useMemo(() => activeCategory === 'All' ? found : found.filter(p => (p.category || 'Other') === activeCategory), [found, activeCategory]);

  function resetFilters() {
    haptics.select();
    setQuery('');
    setActiveCategory('All');
    searchRef.current?.clearText?.();
  }

  const categoryRow = category => {
    const chosen = activeCategory === category;
    const size = category === 'All' ? found.length : found.filter(p => (p.category || 'Other') === category).length;
    return <Pressable
        key={category}
        onLayout={desktop ? undefined : event => {
          const { x, width } = event.nativeEvent.layout;
          setPlaces(all => all[category]?.x === x && all[category].width === width ? all : { ...all, [category]: { x, width } });
        }}
        onPress={() => {
          if (!chosen) haptics.select();
          setActiveCategory(category);
        }}
        accessibilityRole="tab"
        accessibilityState={{ selected: chosen }}
        style={({ hovered }) => desktop
          ? [styles.menuRow, (chosen || hovered) && { backgroundColor: chosen ? colors.ink : colors.surface }]
          : styles.tab}
      >
        <Text style={[Type.subhead, Type.medium, desktop && styles.menuName, { color: chosen ? colors.background : colors.ink }]} numberOfLines={1}>{category}</Text>
        {desktop ? <Text style={[Type.footnote, { color: chosen ? colors.background : colors.muted }]}>{size}</Text> : null}
      </Pressable>;
  };
  const count = n => `${n} ${n === 1 ? 'product' : 'products'}`;

  const results = <>
      {Platform.OS === 'web' ? <SearchField ref={webSearchRef} value={query} onChange={setQuery} /> : null}
      {desktop ? null : <ScrollView ref={tabsRef} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.tabs, { paddingHorizontal: side }]} style={[{ marginHorizontal: -side }, FADE]}>
          {place === undefined ? null : <Slide to={place} width={places[activeCategory].width} style={[styles.tabMark, { backgroundColor: colors.ink }]} />}
          {['All', ...categories].map(categoryRow)}
        </ScrollView>}
      <View style={styles.meta}>
        <BranchLine branchId={branchId} onPress={() => setBranchModalOpen(true)} />
        <Text style={[Type.subhead, styles.found, { color: colors.muted }]} numberOfLines={1}>{count(visibleProducts.length)}</Text>
      </View>
      <Swap id={activeCategory} by={12}>{visibleProducts.length > 0
        ? <ProductGrid products={visibleProducts} columns={columns} />
        : found.length > 0 && query.trim()
          ? <EmptyState title={`Nothing in ${activeCategory}`} message={`“${query.trim()}” is in ${found.length === 1 ? 'one product' : count(found.length)} elsewhere`} action={<Button title="Look in all products" small onPress={() => setActiveCategory('All')} style={styles.again} />} />
          : <EmptyState title="Nothing found" message={query.trim() ? `No product matches “${query.trim()}”` : 'There is nothing in this category yet'} action={<Button title="Show all products" small onPress={resetFilters} style={styles.again} />} />}</Swap>
    </>;

  return <>
      {Platform.OS !== 'web' ? <Stack.Title large>Products</Stack.Title> : null}
      <HeaderActions title="Products" />
      {Platform.OS !== 'web' ? <Stack.SearchBar ref={searchRef} placement="automatic" placeholder="Search tools, paint, tiles" hideWhenScrolling={false} tintColor={colors.link} onChangeText={event => setQuery(event.nativeEvent.text)} onCancelButtonPress={() => setQuery('')} /> : null}

      <ScrollView style={{ backgroundColor: colors.background }} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={[styles.content, page]} keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <PageTitle>Products</PageTitle>
        {desktop ? <View style={styles.split}>
            <View style={styles.menu} accessibilityRole="tablist">{['All', ...categories].map(categoryRow)}</View>
            <View style={styles.results}>{results}</View>
          </View> : results}
      </ScrollView>

      <BranchPickerModal visible={branchModalOpen} selectedBranchId={branchId} allowEmpty onSelect={setBranchId} onClose={() => setBranchModalOpen(false)} />
    </>;
}

const styles = StyleSheet.create({
  content: { paddingTop: 8, paddingBottom: 48, gap: 16 },
  tabs: { gap: 4 },
  tab: { height: 44, paddingHorizontal: 16, justifyContent: 'center' },
  tabMark: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: Radii.control },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: -12, marginBottom: -4 },
  found: { marginLeft: 'auto', flexShrink: 0 },
  again: { marginTop: 8 },
  split: { flexDirection: 'row', alignItems: 'flex-start', gap: 32, paddingTop: 8 },
  menu: { width: 208, gap: 4, marginLeft: -16 },
  menuRow: { height: 44, paddingHorizontal: 16, borderRadius: Radii.cardSm, flexDirection: 'row', alignItems: 'center', gap: 8 },
  menuName: { flex: 1 },
  results: { flex: 1, gap: 16 }
});
