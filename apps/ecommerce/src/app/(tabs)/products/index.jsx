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
import { Radii, Type } from '@/constants/theme';
import { getCatalogForBranch, STORE_PRODUCTS } from '@/data/catalog';
import { usePage } from '@/hooks/use-page';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { searchProducts } from '@/lib/productSearch';
import { useReservationCart } from '@/store/cartStore';
import { computeReservedStockMap, useReservationsStore } from '@/store/reservationsStore';

export default function ProductsScreen() {
  const params = useLocalSearchParams();
  const {
    colors
  } = useShopTheme();
  const { columns, desktop, side, page } = usePage();
  const searchRef = useRef(null);
  const webSearchRef = useRef(null);
  const chipsRef = useRef(null);

  const branchId = useReservationCart(s => s.branchId);
  const setBranchId = useReservationCart(s => s.setBranchId);
  const reservations = useReservationsStore(s => s.records);

  const [activeCategory, setActiveCategory] = useState(typeof params.category === 'string' && params.category ? params.category : 'All');
  const [query, setQuery] = useState(typeof params.search === 'string' ? params.search : '');
  const [branchModalOpen, setBranchModalOpen] = useState(false);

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
        // A category chosen on Home may stand outside the row
        onLayout={chosen && !desktop ? event => chipsRef.current?.scrollTo({ x: Math.max(0, event.nativeEvent.layout.x - side - 56), animated: false }) : undefined}
        onPress={() => {
          if (!chosen) haptics.select();
          setActiveCategory(category);
        }}
        accessibilityRole="tab"
        accessibilityState={{ selected: chosen }}
        style={({ hovered }) => desktop
          ? [styles.menuRow, (chosen || hovered) && { backgroundColor: chosen ? colors.surface : colors.fill }]
          : [styles.chip, { backgroundColor: chosen ? colors.accent : colors.surface }]}
      >
        {desktop ? <View style={[styles.menuMark, chosen && { backgroundColor: colors.tool }]} /> : null}
        <Text style={[Type.subhead, Type.medium, desktop && styles.menuName, { color: chosen && !desktop ? colors.onAccent : colors.ink }]} numberOfLines={1}>{category}</Text>
        {desktop ? <Text style={[Type.footnote, { color: colors.muted }]}>{size}</Text> : null}
      </Pressable>;
  };
  const count = n => `${n} ${n === 1 ? 'product' : 'products'}`;

  const results = <>
      {Platform.OS === 'web' ? <SearchField ref={webSearchRef} value={query} onChange={setQuery} /> : null}
      {desktop ? null : <ScrollView ref={chipsRef} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.chips, { paddingHorizontal: side }]} style={{ marginHorizontal: -side }}>
          {['All', ...categories].map(categoryRow)}
        </ScrollView>}
      <View style={styles.meta}>
        <BranchLine branchId={branchId} onPress={() => setBranchModalOpen(true)} />
        <Text style={[Type.subhead, styles.found, { color: colors.muted }]} numberOfLines={1}>{count(visibleProducts.length)}</Text>
      </View>
      {visibleProducts.length > 0
        ? <ProductGrid products={visibleProducts} columns={columns} />
        : found.length > 0 && query.trim()
          ? <EmptyState title={`Nothing in ${activeCategory}`} message={`“${query.trim()}” is in ${found.length === 1 ? 'one product' : count(found.length)} elsewhere`} action={<Button title="Look in all products" small onPress={() => setActiveCategory('All')} style={styles.again} />} />
          : <EmptyState title="Nothing found" message={query.trim() ? `No product matches “${query.trim()}”` : 'There is nothing in this category yet'} action={<Button title="Show all products" small onPress={resetFilters} style={styles.again} />} />}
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
  chips: { gap: 8 },
  chip: { height: 40, paddingHorizontal: 16, borderRadius: Radii.pill, alignItems: 'center', justifyContent: 'center' },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 12, marginVertical: -4 },
  found: { marginLeft: 'auto', flexShrink: 0 },
  again: { marginTop: 8 },
  split: { flexDirection: 'row', alignItems: 'flex-start', gap: 32, paddingTop: 8 },
  menu: { width: 208, gap: 2, marginLeft: -12 },
  menuRow: { height: 40, paddingHorizontal: 12, borderRadius: Radii.cardSm, flexDirection: 'row', alignItems: 'center', gap: 8 },
  menuMark: { width: 3, height: 16, borderRadius: 2 },
  menuName: { flex: 1 },
  results: { flex: 1, gap: 16 }
});
