import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { BranchPickerModal } from '@/components/BranchPickerModal';
import { HeaderActions } from '@/components/HeaderActions';
import { ProductVisual } from '@/components/ProductVisual';
import { EmptyState } from '@/components/ui/Grouped';
import { Icon } from '@/components/ui/Icon';
import { PressableScale } from '@/components/ui/PressableScale';
import { QuickAddButton } from '@/components/ui/QuickAddButton';
import { Radii, Spacing, Type } from '@/constants/theme';
import { formatPrice, getBranchById, getCatalogForBranch, STORE_PRODUCTS } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { useReservationCart } from '@/store/cartStore';
import { computeReservedStockMap, useReservationsStore } from '@/store/reservationsStore';

export default function ProductsScreen() {
  const params = useLocalSearchParams();
  const {
    colors
  } = useShopTheme();
  const searchRef = useRef(null);

  const branchId = useReservationCart(s => s.branchId);
  const setBranchId = useReservationCart(s => s.setBranchId);
  const addItem = useReservationCart(s => s.addItem);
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

  // When arriving from Home's search bar, smoothly focus the native header search bar.
  useEffect(() => {
    if (!params.focusSearch) return;
    const timer = setTimeout(() => {
      searchRef.current?.focus?.();
    }, 180);
    return () => clearTimeout(timer);
  }, [params.focusSearch]);

  const reservedMap = useMemo(() => computeReservedStockMap(reservations), [reservations]);
  const products = useMemo(() => getCatalogForBranch(branchId, reservedMap), [branchId, reservedMap]);
  const categories = useMemo(() => [...new Set(STORE_PRODUCTS.map(p => p.category || 'Other'))].sort((a, b) => a.localeCompare(b)), []);
  const selectedBranch = getBranchById(branchId);

  const normalizedQuery = query.trim().toLowerCase();
  const visibleProducts = useMemo(() => products.filter(product => {
    const matchesCategory = activeCategory === 'All' || (product.category || 'Other') === activeCategory;
    const matchesSearch = !normalizedQuery || `${product.name} ${product.category} ${product.description} ${product.sku} ${product.brand}`.toLowerCase().includes(normalizedQuery);
    return matchesCategory && matchesSearch;
  }), [products, activeCategory, normalizedQuery]);

  function resetFilters() {
    haptics.select();
    setQuery('');
    setActiveCategory('All');
    searchRef.current?.clearText?.();
  }

  function handleQuickAdd(product) {
    addItem({
      id: product._id,
      name: product.name,
      price: product.sellingPrice,
      unit: product.unit
    }, 1, false);
  }

  return <>
      <Stack.Title large>Products</Stack.Title>
      <HeaderActions />
      <Stack.SearchBar ref={searchRef} placement="automatic" placeholder="Search products, brands, SKUs…" hideWhenScrolling={false} tintColor={colors.accent} onChangeText={event => setQuery(event.nativeEvent.text)} onCancelButtonPress={() => setQuery('')} />

      <ScrollView style={[styles.screen, {
      backgroundColor: colors.background
    }]} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content} keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        {/* Quiet Apple-Store-style Branch Selector Bar */}
        <Pressable onPress={() => {
        haptics.tap();
        setBranchModalOpen(true);
      }} style={({
        pressed
      }) => [styles.branchBar, {
        borderBottomColor: colors.line,
        opacity: pressed ? 0.6 : 1
      }]}>
          <Icon sf="mappin.and.ellipse" ion="location-outline" size={16} color={colors.accent} />
          <Text style={[Type.subhead, {
          color: colors.muted
        }]}>Pickup:</Text>
          <Text style={[Type.subhead, styles.branchValue, {
          color: colors.ink
        }]} numberOfLines={1}>
            {selectedBranch ? `${selectedBranch.name} (${selectedBranch.code})` : 'All Branches'}
          </Text>
          <Icon sf="chevron.down" ion="chevron-down" size={12} weight="semibold" color={colors.muted} />
        </Pressable>

        {/* Minimal Category Strip */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.categoryRow} style={styles.bleedHorizontal}>
          {['All', ...categories].map(category => {
          const selected = activeCategory === category;
          return <Pressable key={category} onPress={() => {
            if (!selected) haptics.select();
            setActiveCategory(category);
          }} accessibilityRole="tab" accessibilityState={{
            selected
          }} style={[styles.chip, {
            backgroundColor: selected ? colors.ink : colors.surface
          }]}>
                <Text style={[Type.footnote, styles.chipText, {
              color: selected ? colors.background : colors.muted
            }]}>
                  {category === 'All' ? 'All' : category}
                </Text>
              </Pressable>;
        })}
        </ScrollView>

        {/* Quiet Count & Clear */}
        <View style={styles.metaRow}>
          <Text style={[Type.footnote, {
          color: colors.muted
        }]}>
            {visibleProducts.length} {visibleProducts.length === 1 ? 'product' : 'products'}
            {query.trim() ? ` for “${query.trim()}”` : activeCategory !== 'All' ? ` in ${activeCategory}` : ''}
          </Text>
          {(query.length > 0 || activeCategory !== 'All') ? <Pressable onPress={resetFilters} hitSlop={8}>
              <Text style={[Type.footnote, styles.resetText, {
            color: colors.accent
          }]}>Clear</Text>
            </Pressable> : null}
        </View>

        {/* Airy 2-Column Visual Product Grid (ScrollView keeps iOS 26 minimize-on-scroll working) */}
        {visibleProducts.length > 0 ? <View style={styles.grid}>
            {visibleProducts.map(product => {
          const outOfStock = Boolean(branchId && product.availableQuantity === 0);
          const stockColor = !branchId ? colors.tertiary : outOfStock ? colors.danger : colors.success;
          const stockText = !branchId ? 'Select branch' : outOfStock ? 'Out of stock' : `${product.availableQuantity} in stock`;
          return <View key={product._id} style={styles.card}>
                  <PressableScale haptic scaleTo={0.97} onPress={() => router.push(`/product/${product._id}`)} style={[styles.imageStage, {
              backgroundColor: colors.imageBackdrop
            }]}>
                    <ProductVisual product={product} size={52} />
                    <View style={styles.quickAddCorner}>
                      <QuickAddButton variant="floating" size={32} disabled={outOfStock} onPress={() => handleQuickAdd(product)} accessibilityLabel={`Add ${product.name} to cart`} />
                    </View>
                  </PressableScale>

                  <Pressable onPress={() => {
              haptics.tap();
              router.push(`/product/${product._id}`);
            }} style={styles.cardCopy}>
                    <Text style={[Type.caption, {
                color: colors.muted
              }]} numberOfLines={1}>
                      {product.brand || product.category}
                    </Text>
                    <Text style={[Type.subhead, styles.productName, {
                color: colors.ink
              }]} numberOfLines={2}>
                      {product.name}
                    </Text>
                    <View style={styles.priceLine}>
                      <Text style={[Type.callout, styles.price, {
                  color: colors.ink
                }]}>
                        {formatPrice(product.sellingPrice)}
                      </Text>
                      <Text style={[Type.caption, {
                  color: colors.muted
                }]}>/ {product.unit}</Text>
                    </View>
                    <View style={styles.stockLine}>
                      <View style={[styles.stockDot, {
                  backgroundColor: stockColor
                }]} />
                      <Text style={[Type.caption, {
                  color: outOfStock ? colors.danger : colors.muted
                }]} numberOfLines={1}>
                        {stockText}
                      </Text>
                    </View>
                  </Pressable>
                </View>;
        })}
          </View> : <EmptyState sf="magnifyingglass" icon="search-outline" title="No Products Found" message="Try a different search term or browse all categories." action={<PressableScale haptic onPress={resetFilters} style={[styles.emptyBtn, {
        backgroundColor: colors.ink
      }]}>
                <Text style={[Type.subhead, {
          color: colors.background,
          fontWeight: '600'
        }]}>Show All Products</Text>
              </PressableScale>} />}
      </ScrollView>

      <BranchPickerModal visible={branchModalOpen} selectedBranchId={branchId} allowEmpty onSelect={setBranchId} onClose={() => setBranchModalOpen(false)} />
    </>;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1
  },
  content: {
    paddingHorizontal: Spacing.xl,
    paddingTop: Spacing.xs,
    paddingBottom: 60,
    gap: 16
  },
  branchBar: {
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6
  },
  branchValue: {
    fontWeight: '600',
    flex: 1
  },
  bleedHorizontal: {
    marginHorizontal: -Spacing.xl
  },
  categoryRow: {
    paddingHorizontal: Spacing.xl,
    gap: 8
  },
  chip: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  chipText: {
    fontWeight: '600'
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  resetText: {
    fontWeight: '600'
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: 24
  },
  card: {
    width: '47.8%',
    gap: 10
  },
  imageStage: {
    aspectRatio: 1,
    borderRadius: Radii.cardSm,
    borderCurve: 'continuous',
    overflow: 'hidden',
    position: 'relative'
  },
  quickAddCorner: {
    position: 'absolute',
    right: 9,
    bottom: 9
  },
  cardCopy: {
    gap: 3,
    paddingHorizontal: 2
  },
  productName: {
    fontWeight: '600'
  },
  priceLine: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 4,
    marginTop: 2
  },
  price: {
    fontWeight: '700'
  },
  stockLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 1
  },
  stockDot: {
    width: 6,
    height: 6,
    borderRadius: Radii.pill
  },
  emptyBtn: {
    marginTop: 8,
    height: 44,
    paddingHorizontal: 22,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  }
});
