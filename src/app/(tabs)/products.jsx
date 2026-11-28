import React, { useMemo, useState } from 'react';
import { FlatList, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { AppHeader } from '@/components/AppHeader';
import { BranchPickerModal } from '@/components/BranchPickerModal';
import { ProductVisual } from '@/components/ProductVisual';
import { Radii, Spacing } from '@/constants/theme';
import { formatPrice, getBranchById, getCatalogForBranch, STORE_PRODUCTS } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { useReservationCart } from '@/store/cartStore';
import { computeReservedStockMap, useReservationsStore } from '@/store/reservationsStore';

export default function ProductsScreen() {
  const params = useLocalSearchParams();
  const {
    colors
  } = useShopTheme();
  const branchId = useReservationCart(s => s.branchId);
  const setBranchId = useReservationCart(s => s.setBranchId);
  const addItem = useReservationCart(s => s.addItem);
  const reservations = useReservationsStore(s => s.records);
  const [activeCategory, setActiveCategory] = useState(params.category || 'All');
  const [query, setQuery] = useState(params.search || '');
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
    setQuery('');
    setActiveCategory('All');
  }
  function handleAddToCart(product) {
    if (Platform.OS !== 'web') {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }
    addItem({
      id: product._id,
      name: product.name,
      price: product.sellingPrice,
      unit: product.unit
    });
  }
  function renderProduct({
    item: product
  }) {
    const outOfStock = Boolean(branchId && product.availableQuantity === 0);
    const stockText = !branchId ? 'Choose a branch to check stock' : (product.availableQuantity ?? 0) > 0 ? `${product.availableQuantity} available at ${selectedBranch?.code || 'branch'}` : `Out of stock at ${selectedBranch?.code || 'branch'}`;
    return <View style={styles.card}>
        <Pressable onPress={() => router.push(`/product/${product._id}`)} style={styles.cardLink}>
          <View style={[styles.imageBox, {
          backgroundColor: colors.surface
        }]}>
            <ProductVisual product={product} size={48} />
          </View>
          <View style={styles.cardDetails}>
            <Text style={[styles.metaText, {
            color: colors.muted
          }]} numberOfLines={1}>
              {product.brand ? `${product.brand} · ` : ''}
              {product.sku}
            </Text>
            <Text style={[styles.productName, {
            color: colors.ink
          }]} numberOfLines={2}>
              {product.name}
            </Text>
            <Text style={[styles.priceText, {
            color: colors.ink
          }]}>
              {formatPrice(product.sellingPrice)}{' '}
              <Text style={[styles.unitText, {
              color: colors.muted
            }]}>
                / {product.unit}
              </Text>
            </Text>
            <Text style={[styles.stockText, {
            color: outOfStock ? colors.danger : colors.muted
          }]} numberOfLines={1}>
              {stockText}
            </Text>
          </View>
        </Pressable>

        <Pressable disabled={outOfStock} onPress={() => handleAddToCart(product)} style={({
        pressed
      }) => [styles.addButton, {
        borderColor: outOfStock ? colors.surface : pressed ? colors.accent : colors.line,
        backgroundColor: outOfStock ? colors.surface : pressed ? colors.accentSoft : 'transparent'
      }]}>
          <Text style={[styles.addButtonText, {
          color: outOfStock ? colors.muted : colors.ink
        }]}>
            {outOfStock ? 'Out of stock' : 'Add to cart'}
          </Text>
        </Pressable>
      </View>;
  }
  return <View style={[styles.screen, {
    backgroundColor: colors.background
  }]}>
      <AppHeader title="Products" showBrand={false} />

      <FlatList data={visibleProducts} keyExtractor={item => item._id} renderItem={renderProduct} numColumns={2} columnWrapperStyle={styles.gridRow} contentContainerStyle={styles.listContent} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" ListHeaderComponent={<View style={styles.headerBlock}>
            <View style={styles.titleBlock}>
              <Text style={[styles.pageTitle, {
          color: colors.ink
        }]}>Products</Text>
              <Text style={[styles.pageSubtitle, {
          color: colors.muted
        }]}>
                The right supplies, all in one place.
              </Text>
            </View>

            {/* Search Input */}
            <View style={[styles.searchBar, {
        backgroundColor: colors.surface,
        borderColor: colors.line
      }]}>
              <Ionicons name="search-outline" size={18} color={colors.muted} />
              <TextInput style={[styles.searchInput, {
          color: colors.ink
        }]} placeholder="Search products, SKU, brand…" placeholderTextColor={colors.muted} value={query} onChangeText={setQuery} returnKeyType="search" />
              {query.length > 0 && <Pressable onPress={() => setQuery('')} hitSlop={8}>
                  <Ionicons name="close-circle" size={18} color={colors.muted} />
                </Pressable>}
            </View>

            {/* Category Filter Pills */}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.categoryRow}>
              {['All', ...categories].map(category => {
          const selected = activeCategory === category;
          return <Pressable key={category} onPress={() => setActiveCategory(category)} style={[styles.categoryPill, {
            backgroundColor: selected ? colors.ink : colors.surface
          }]}>
                    <Text style={[styles.categoryPillText, {
              color: selected ? colors.background : colors.muted
            }]}>
                      {category === 'All' ? 'All products' : category}
                    </Text>
                  </Pressable>;
        })}
            </ScrollView>

            {/* Branch Stock Selector */}
            <Pressable onPress={() => setBranchModalOpen(true)} style={[styles.branchControl, {
        backgroundColor: colors.surface,
        borderColor: colors.line
      }]}>
              <View style={styles.branchControlLeft}>
                <Ionicons name="location-outline" size={17} color={colors.accent} />
                <View style={{
            flex: 1
          }}>
                  <Text style={[styles.branchLabel, {
              color: colors.muted
            }]}>
                    Check stock at
                  </Text>
                  <Text style={[styles.branchValue, {
              color: colors.ink
            }]} numberOfLines={1}>
                    {selectedBranch ? `${selectedBranch.name} (${selectedBranch.code})` : 'Choose a branch'}
                  </Text>
                </View>
              </View>
              <Ionicons name="chevron-down" size={18} color={colors.muted} />
            </Pressable>

            {/* Result Counter */}
            <View style={styles.resultsBar}>
              <Text style={[styles.resultsText, {
          color: colors.muted
        }]}>
                {visibleProducts.length}{' '}
                {visibleProducts.length === 1 ? 'product' : 'products'}
                {query ? ` for “${query}”` : activeCategory !== 'All' ? ` in ${activeCategory}` : ''}
              </Text>
              {(query.length > 0 || activeCategory !== 'All') && <Pressable onPress={resetFilters} hitSlop={8}>
                  <Text style={[styles.clearLink, {
            color: colors.accent
          }]}>
                    Clear filters
                  </Text>
                </Pressable>}
            </View>
          </View>} ListEmptyComponent={<View style={styles.emptyState}>
            <Ionicons name="search-outline" size={34} color={colors.muted} />
            <Text style={[styles.emptyTitle, {
        color: colors.ink
      }]}>
              No products found
            </Text>
            <Text style={[styles.emptyDesc, {
        color: colors.muted
      }]}>
              Try a different search or browse all products.
            </Text>
            <Pressable onPress={resetFilters} style={[styles.outlineBtn, {
        borderColor: colors.line
      }]}>
              <Text style={[styles.outlineBtnText, {
          color: colors.ink
        }]}>
                View all products
              </Text>
            </Pressable>
          </View>} />

      <BranchPickerModal visible={branchModalOpen} selectedBranchId={branchId} allowEmpty onSelect={setBranchId} onClose={() => setBranchModalOpen(false)} />
    </View>;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1
  },
  listContent: {
    paddingHorizontal: Spacing.lg,
    paddingBottom: 36
  },
  headerBlock: {
    paddingTop: Spacing.lg,
    gap: 14
  },
  titleBlock: {
    gap: 4
  },
  pageTitle: {
    fontSize: 30,
    fontWeight: '700',
    letterSpacing: -0.9
  },
  pageSubtitle: {
    fontSize: 14
  },
  searchBar: {
    minHeight: 44,
    borderRadius: Radii.pill,
    borderWidth: 1,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 9
  },
  categoryRow: {
    gap: 8,
    paddingVertical: 2
  },
  categoryPill: {
    minHeight: 38,
    paddingHorizontal: 15,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  categoryPillText: {
    fontSize: 13,
    fontWeight: '600'
  },
  branchControl: {
    borderRadius: Radii.field,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8
  },
  branchControlLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10
  },
  branchLabel: {
    fontSize: 11
  },
  branchValue: {
    fontSize: 14,
    fontWeight: '600'
  },
  resultsBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 2,
    paddingBottom: 6
  },
  resultsText: {
    fontSize: 13,
    flex: 1
  },
  clearLink: {
    fontSize: 13,
    fontWeight: '600'
  },
  gridRow: {
    gap: 12,
    marginBottom: 22
  },
  card: {
    flex: 1,
    maxWidth: '48.4%',
    justifyContent: 'space-between'
  },
  cardLink: {
    flex: 1
  },
  imageBox: {
    aspectRatio: 1,
    borderRadius: Radii.cardSm,
    overflow: 'hidden'
  },
  cardDetails: {
    paddingTop: 10,
    paddingBottom: 10,
    paddingHorizontal: 2,
    gap: 4
  },
  metaText: {
    fontSize: 11
  },
  productName: {
    fontSize: 14,
    fontWeight: '600',
    lineHeight: 19
  },
  priceText: {
    fontSize: 15,
    fontWeight: '700',
    marginTop: 2
  },
  unitText: {
    fontSize: 12,
    fontWeight: '400'
  },
  stockText: {
    fontSize: 11,
    marginTop: 2
  },
  addButton: {
    minHeight: 40,
    borderRadius: Radii.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10
  },
  addButtonText: {
    fontSize: 13,
    fontWeight: '600'
  },
  emptyState: {
    paddingVertical: 56,
    alignItems: 'center',
    gap: 10
  },
  emptyTitle: {
    fontSize: 20,
    fontWeight: '600'
  },
  emptyDesc: {
    fontSize: 14,
    textAlign: 'center',
    maxWidth: 280,
    marginBottom: 8
  },
  outlineBtn: {
    minHeight: 44,
    paddingHorizontal: 20,
    borderRadius: Radii.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center'
  },
  outlineBtnText: {
    fontSize: 14,
    fontWeight: '600'
  }
});
