import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { BranchPickerModal } from '@/components/BranchPickerModal';
import { HeaderActions } from '@/components/HeaderActions';
import { ProductVisual } from '@/components/ProductVisual';
import { EmptyState } from '@/components/ui/Grouped';
import { Icon } from '@/components/ui/Icon';
import { PressableScale } from '@/components/ui/PressableScale';
import { QuickAddButton } from '@/components/ui/QuickAddButton';
import { Fonts, Radii, Spacing, Type } from '@/constants/theme';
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
  const webSearchRef = useRef(null);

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
      {Platform.OS !== 'web' ? <Stack.SearchBar ref={searchRef} placement="automatic" placeholder="Search" hideWhenScrolling={false} tintColor={colors.accent} onChangeText={event => setQuery(event.nativeEvent.text)} onCancelButtonPress={() => setQuery('')} /> : null}

      <ScrollView style={[styles.screen, {
      backgroundColor: colors.background
    }]} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content} keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        {/* Native iOS-style UISearchBar for Web */}
        {Platform.OS === 'web' ? <View style={[styles.webSearchField, {
        backgroundColor: colors.fill
      }]}>
            <Icon sf="magnifyingglass" ion="search" size={16} color={colors.tertiary} />
            <TextInput ref={webSearchRef} value={query} onChangeText={setQuery} placeholder="Search drills, paint, tiles, SKUs" placeholderTextColor={colors.tertiary} style={[Type.callout, styles.webSearchInput, {
          color: colors.ink
        }]} />
            {query.length > 0 ? <Pressable onPress={() => setQuery('')} hitSlop={8} accessibilityLabel="Clear search">
                <Icon sf="xmark.circle.fill" ion="close-circle" size={16} color={colors.tertiary} />
              </Pressable> : null}
          </View> : null}

        {/* iOS Inset Grouped Store Selector */}
        <PressableScale haptic scaleTo={0.99} onPress={() => setBranchModalOpen(true)} style={[styles.branchBar, {
        backgroundColor: colors.surface
      }]}>
          <View style={[styles.branchIconBadge, {
          backgroundColor: colors.accentSoft
        }]}>
            <Icon sf="mappin.and.ellipse" ion="location" size={14} weight="semibold" color={colors.accent} />
          </View>
          <Text style={[Type.footnote, {
          color: colors.muted
        }]}>Pickup</Text>
          <Text style={[Type.subhead, styles.branchValue, {
          color: colors.ink
        }]} numberOfLines={1}>
            {selectedBranch ? selectedBranch.name : 'All Branches'}
          </Text>
          {selectedBranch ? <Text style={[Type.caption2, Type.tabular, {
          color: colors.accent
        }]}>
              {selectedBranch.code}
            </Text> : null}
          <Icon sf="chevron.right" ion="chevron-forward" size={12} weight="semibold" color={colors.tertiary} />
        </PressableScale>

        {/* iOS Capsule Category Filter Strip */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.categoryRow} style={styles.bleedHorizontal}>
          {['All', ...categories].map(category => {
          const selected = activeCategory === category;
          return <Pressable key={category} onPress={() => {
            if (!selected) haptics.select();
            setActiveCategory(category);
          }} accessibilityRole="tab" accessibilityState={{
            selected
          }} style={[styles.chip, {
            backgroundColor: selected ? colors.accent : colors.surface
          }]}>
                <Text style={[Type.footnote, styles.chipText, {
              color: selected ? colors.onAccent : colors.ink
            }]}>
                  {category === 'All' ? 'All' : category}
                </Text>
              </Pressable>;
        })}
        </ScrollView>

        {/* Results Meta */}
        <View style={styles.metaRow}>
          <Text style={[Type.footnote, Type.tabular, {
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

        {/* 2-Column iOS Card Grid */}
        {visibleProducts.length > 0 ? <View style={styles.grid}>
            {visibleProducts.map(product => {
          const outOfStock = Boolean(branchId && product.availableQuantity === 0);
          const stockColor = !branchId ? colors.tertiary : outOfStock ? colors.danger : colors.success;
          const stockText = !branchId ? 'Select branch' : outOfStock ? 'Out of stock' : `${product.availableQuantity} in stock`;
          return <View key={product._id} style={[styles.card, {
            backgroundColor: colors.surface
          }]}>
                  <PressableScale haptic scaleTo={0.98} onPress={() => router.push(`/product/${product._id}`)} style={styles.imageStage}>
                    <ProductVisual product={product} size={52} />
                    <View style={styles.quickAddCorner}>
                      <QuickAddButton variant="floating" size={32} disabled={outOfStock} onPress={() => handleQuickAdd(product)} accessibilityLabel={`Add ${product.name} to bag`} />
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
                      <Text style={[Type.body, Type.tabular, styles.price, {
                  color: colors.ink
                }]}>
                        {formatPrice(product.sellingPrice)}
                      </Text>
                      <Text style={[Type.caption, {
                  color: colors.tertiary
                }]}>/ {product.unit}</Text>
                    </View>
                    <View style={styles.stockLine}>
                      <View style={[styles.stockDot, {
                  backgroundColor: stockColor
                }]} />
                      <Text style={[Type.caption, Type.tabular, {
                  color: outOfStock ? colors.danger : colors.muted
                }]} numberOfLines={1}>
                        {stockText}
                      </Text>
                    </View>
                  </Pressable>
                </View>;
        })}
          </View> : <EmptyState sf="magnifyingglass" icon="search-outline" title="No Products Found" message="Try another search term or view all categories." action={<PressableScale haptic onPress={resetFilters} style={[styles.emptyBtn, {
        backgroundColor: colors.accent
      }]}>
                <Text style={[Type.subhead, {
          color: colors.onAccent,
          fontFamily: Fonts.sansSemi,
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
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.sm,
    paddingBottom: 48,
    gap: Spacing.md
  },
  webSearchField: {
    height: 38,
    paddingHorizontal: Spacing.md,
    borderRadius: 12,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm
  },
  webSearchInput: {
    flex: 1,
    paddingVertical: Spacing.xs,
    outlineStyle: 'none'
  },
  branchBar: {
    height: 46,
    paddingHorizontal: Spacing.md,
    borderRadius: 14,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm
  },
  branchIconBadge: {
    width: 28,
    height: 28,
    borderRadius: 8,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center'
  },
  branchValue: {
    fontFamily: Fonts.sansSemi,
    fontWeight: '600',
    flex: 1
  },
  bleedHorizontal: {
    marginHorizontal: -Spacing.lg
  },
  categoryRow: {
    paddingHorizontal: Spacing.lg,
    gap: Spacing.sm
  },
  chip: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  chipText: {
    fontFamily: Fonts.sansMedium,
    fontWeight: '500'
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2
  },
  resetText: {
    fontFamily: Fonts.sansSemi,
    fontWeight: '600'
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: Spacing.md
  },
  card: {
    width: '48.2%',
    borderRadius: Radii.card,
    borderCurve: 'continuous',
    overflow: 'hidden'
  },
  imageStage: {
    aspectRatio: 1,
    overflow: 'hidden',
    position: 'relative'
  },
  quickAddCorner: {
    position: 'absolute',
    right: Spacing.sm,
    bottom: Spacing.sm
  },
  cardCopy: {
    padding: Spacing.md,
    gap: 3
  },
  productName: {
    fontFamily: Fonts.sansMedium,
    fontWeight: '500',
    minHeight: 38
  },
  priceLine: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: Spacing.xs,
    marginTop: 2
  },
  price: {
    fontFamily: Fonts.sansBold,
    fontWeight: '700'
  },
  stockLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 2
  },
  stockDot: {
    width: 6,
    height: 6,
    borderRadius: Radii.pill
  },
  emptyBtn: {
    marginTop: Spacing.sm,
    height: 44,
    paddingHorizontal: Spacing.xl,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  }
});
