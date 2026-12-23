import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { ChevronLeft, ShoppingBag } from 'lucide-react-native';
import ShareIcon from '@expo/material-symbols/share.xml';
import ShoppingCartIcon from '@expo/material-symbols/shopping_cart.xml';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BranchPickerModal } from '@/components/BranchPickerModal';
import { ProductCard } from '@/components/ProductCard';
import { ProductVisual } from '@/components/ProductVisual';
import { GlassSurface, hasLiquidGlass } from '@/components/ui/GlassSurface';
import { EmptyState, GroupedSection, ListRow, SectionHeading } from '@/components/ui/Grouped';
import { Icon } from '@/components/ui/Icon';
import { PressableScale } from '@/components/ui/PressableScale';
import { Fonts, Radii, Spacing, Type } from '@/constants/theme';
import { formatPrice, getBranchById, getCatalogForBranch, getProductById, splitName } from '@/data/catalog';
import { usePage } from '@/hooks/use-page';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { useReservationCart } from '@/store/cartStore';
import { computeReservedStockMap, useReservationsStore } from '@/store/reservationsStore';

export default function ProductDetailsScreen() {
  const {
    id
  } = useLocalSearchParams();
  const { wide, gutter, page } = usePage();
  const insets = useSafeAreaInsets();
  const {
    colors
  } = useShopTheme();

  const branchId = useReservationCart(s => s.branchId);
  const setBranchId = useReservationCart(s => s.setBranchId);
  const addItem = useReservationCart(s => s.addItem);
  const showCart = useReservationCart(s => s.show);
  const draft = useReservationCart(s => s.draft);
  const reservations = useReservationsStore(s => s.records);

  const [quantity, setQuantity] = useState(1);
  const [addedFeedback, setAddedFeedback] = useState(false);
  const [branchModalOpen, setBranchModalOpen] = useState(false);
  const feedbackTimer = useRef(null);

  useEffect(() => () => {
    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
  }, []);

  const reservedMap = useMemo(() => computeReservedStockMap(reservations), [reservations]);
  const product = useMemo(() => id ? getProductById(id, branchId, reservedMap) : undefined, [id, branchId, reservedMap]);
  const relatedProducts = useMemo(() => {
    if (!product) return [];
    const all = getCatalogForBranch(branchId, reservedMap).filter(p => p._id !== product._id);
    const sameCategory = all.filter(p => p.category === product.category);
    return (sameCategory.length ? sameCategory : all).slice(0, 6);
  }, [product, branchId, reservedMap]);

  const selectedBranch = getBranchById(branchId);
  const isOutOfStock = Boolean(branchId && product?.availableQuantity === 0);
  const maxQty = branchId && product?.availableQuantity && product.availableQuantity > 0 ? product.availableQuantity : 99;
  const cartCount = draft?.items?.reduce((sum, item) => sum + Number(item.quantity || 0), 0) || 0;

  function adjustQty(delta) {
    haptics.select();
    setQuantity(prev => Math.max(1, Math.min(maxQty, prev + delta)));
  }

  function handleAddToCart() {
    if (!product || isOutOfStock) return;
    haptics.success();
    addItem({
      id: product._id,
      name: product.name,
      price: product.sellingPrice,
      unit: product.unit
    }, quantity, false);
    setAddedFeedback(true);
    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    feedbackTimer.current = setTimeout(() => setAddedFeedback(false), 1800);
  }

  async function handleShare() {
    if (!product) return;
    haptics.tap();
    try {
      await Share.share({
        title: product.name,
        message: `${product.name} (${product.sku}) — ${formatPrice(product.sellingPrice)} / ${product.unit} at Multirays`
      });
    } catch {
      // Share cancelled
    }
  }

  const headerToolbar = Platform.OS === 'web' ? <Stack.Screen options={{
    title: product?.category || 'Product',
    headerLeft: () => <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.canGoBack() ? router.back() : router.replace('/products')} style={({
      pressed
    }) => [styles.webBack, {
      marginLeft: gutter,
      backgroundColor: colors.surface,
      opacity: pressed ? 0.6 : 1
    }]}>
          <ChevronLeft size={22} color={colors.ink} strokeWidth={1.8} />
        </Pressable>,
    headerRight: () => <Pressable onPress={() => {
      haptics.tap();
      showCart();
    }} style={({
      pressed
    }) => [styles.webCartBtn, {
      marginRight: gutter - 8,
      opacity: pressed ? 0.6 : 1
    }]}>
          <ShoppingBag size={19} color={colors.ink} strokeWidth={1.6} />
          {cartCount > 0 && <View style={[styles.webBadge, {
        backgroundColor: colors.accent
      }]}>
              <Text style={[styles.webBadgeText, Type.tabular, {
          color: colors.onAccent
        }]}>{cartCount}</Text>
            </View>}
        </Pressable>
  }} /> : <Stack.Toolbar placement="right" tintColor={colors.ink}>
      {product ? <Stack.Toolbar.Button icon={process.env.EXPO_OS === 'ios' ? 'square.and.arrow.up' : ShareIcon} onPress={() => void handleShare()} accessibilityLabel="Share product" /> : null}
      <Stack.Toolbar.Button icon={process.env.EXPO_OS === 'ios' ? 'bag' : ShoppingCartIcon} onPress={() => {
      haptics.tap();
      showCart();
    }} accessibilityLabel={`Open bag, ${cartCount} items`}>
        {cartCount > 0 ? <Stack.Toolbar.Badge style={{
        backgroundColor: colors.accent,
        color: colors.onAccent
      }}>{cartCount > 99 ? '99+' : String(cartCount)}</Stack.Toolbar.Badge> : null}
      </Stack.Toolbar.Button>
    </Stack.Toolbar>;

  if (!product) {
    return <>
        {headerToolbar}
        <View style={[styles.notFound, {
        backgroundColor: colors.background
      }]}>
          <EmptyState sf="magnifyingglass" icon="search-outline" title="Product Not Found" message="This item is unavailable or no longer listed in the catalog." action={<PressableScale haptic onPress={() => router.back()} style={[styles.notFoundBtn, {
          backgroundColor: colors.accent
        }]}>
                <Text style={[Type.subhead, {
            color: colors.onAccent,
            fontFamily: Fonts.sansSemi,
            fontWeight: '600'
          }]}>Back to Catalog</Text>
              </PressableScale>} />
        </View>
      </>;
  }

  const stockColor = !branchId ? colors.tertiary : isOutOfStock ? colors.danger : colors.success;
  const { title, detail } = splitName(product.name);
  const lineTotal = product.sellingPrice * quantity;

  const dockInner = <>
      <View style={[styles.stepper, {
      backgroundColor: colors.fill
    }]}>
        <Pressable onPress={() => adjustQty(-1)} disabled={quantity <= 1 || isOutOfStock} accessibilityLabel="Decrease quantity" style={styles.stepBtn}>
          <Icon sf="minus" ion="remove" size={14} weight="semibold" color={quantity <= 1 || isOutOfStock ? colors.tertiary : colors.ink} />
        </Pressable>
        <View style={[styles.stepDiv, {
        backgroundColor: colors.line
      }]} />
        <Text style={[Type.subhead, Type.tabular, styles.stepNum, {
        color: colors.ink
      }]}>{quantity}</Text>
        <View style={[styles.stepDiv, {
        backgroundColor: colors.line
      }]} />
        <Pressable onPress={() => adjustQty(1)} disabled={isOutOfStock || quantity >= maxQty} accessibilityLabel="Increase quantity" style={styles.stepBtn}>
          <Icon sf="plus" ion="add" size={14} weight="semibold" color={isOutOfStock || quantity >= maxQty ? colors.tertiary : colors.ink} />
        </Pressable>
      </View>

      <PressableScale disabled={isOutOfStock} onPress={handleAddToCart} style={[styles.addBtn, {
      backgroundColor: isOutOfStock ? colors.fill : addedFeedback ? colors.success : colors.accent
    }]}>
        <Icon sf={addedFeedback ? 'checkmark' : 'bag.badge.plus'} ion={addedFeedback ? 'checkmark' : 'bag-add-outline'} size={16} weight="semibold" color={isOutOfStock ? colors.muted : addedFeedback ? '#ffffff' : colors.onAccent} />
        <Text style={[Type.subhead, Type.tabular, styles.addBtnText, {
        color: isOutOfStock ? colors.muted : addedFeedback ? '#ffffff' : colors.onAccent
      }]} numberOfLines={1}>
          {addedFeedback ? 'Added to Bag' : isOutOfStock ? 'Out of Stock' : `Add · ${formatPrice(lineTotal)}`}
        </Text>
      </PressableScale>
    </>;

  return <View style={[styles.screen, {
    backgroundColor: colors.background
  }]}>
      {headerToolbar}

      <ScrollView style={styles.scroll} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={[styles.content, page, {
      paddingBottom: Math.max(insets.bottom, 16) + 96
    }]} showsVerticalScrollIndicator={false}>
        <View style={wide ? styles.split : styles.half}>
        {/* Product Photo Card */}
        <View style={[styles.stage, wide && styles.stageWide, {
        backgroundColor: colors.surface
      }]}>
          <ProductVisual product={product} size={96} />
        </View>

        <View style={[styles.half, wide && styles.halfWide]}>
        {/* Title & Price Card */}
        <View style={[styles.titleCard, {
        backgroundColor: colors.surface
      }]}>
          <View style={styles.metaLine}>
            <Text style={[Type.footnote, {
            color: colors.muted
          }]} numberOfLines={1}>
              {[product.brand, product.category].filter(Boolean).join(' · ')}
            </Text>
            <Text style={[Type.caption, Type.tabular, {
            color: colors.tertiary,
            fontFamily: Fonts.sansMedium
          }]}>
              {product.sku}
            </Text>
          </View>

          <Text style={[Type.title1, {
          color: colors.ink
        }]}>{title}</Text>
          {detail ? <Text style={[Type.subhead, { color: colors.muted }]}>{detail}</Text> : null}

          <View style={styles.priceRow}>
            <Text style={[styles.priceValue, Type.tabular, {
            color: colors.ink
          }]}>{formatPrice(product.sellingPrice)}</Text>
            <Text style={[Type.subhead, {
            color: colors.muted
          }]}>/ {product.unit}</Text>
          </View>
        </View>

        {/* Branch Availability */}
        <GroupedSection header="Branch Pickup" footer="Reserve online and pay at pickup. Final prices are verified at the cashier.">
          <ListRow sf="mappin.and.ellipse" icon="location-outline" title={selectedBranch ? selectedBranch.name : 'Choose a Branch'} subtitle={selectedBranch ? selectedBranch.address : 'Select a branch to check stock'} trailing={selectedBranch ? <Text style={[Type.caption2, Type.tabular, {
          color: colors.muted
        }]}>{selectedBranch.code}</Text> : null} chevron onPress={() => {
          haptics.tap();
          setBranchModalOpen(true);
        }} />
          <View style={styles.stockRow}>
            <View style={[styles.stockDot, {
            backgroundColor: stockColor
          }]} />
            <Text style={[Type.subhead, Type.tabular, {
            color: !branchId ? colors.muted : isOutOfStock ? colors.danger : colors.ink,
            fontFamily: Fonts.sansMedium,
            flex: 1
          }]}>
              {!branchId ? 'Select a branch to see pickup availability' : isOutOfStock ? `Out of stock at ${selectedBranch?.code}` : `${product.availableQuantity} available for pickup today`}
            </Text>
          </View>
        </GroupedSection>

        {/* ScanSpace 3D Preview */}
        {product.scanSpace?.enabled ? <GroupedSection header="3D Room Preview">
            <ListRow sf="viewfinder" icon="scan-outline" title="Preview in ScanSpace" subtitle={`Try this ${product.scanSpace.materialType === 'object' ? 'item at real 3D scale' : 'finish on your walls or floor'}`} chevron onPress={() => {
          haptics.tap();
          router.push('/scanspace');
        }} />
          </GroupedSection> : null}

        {/* Description */}
        <GroupedSection header="Description">
          <View style={styles.proseBody}>
            <Text style={[Type.body, {
            color: colors.ink
          }]}>{product.description}</Text>
          </View>
        </GroupedSection>

        {/* Specifications */}
        <GroupedSection header="Specifications">
          <ListRow title="Brand" value={product.brand || 'Multirays'} />
          <ListRow title="SKU" value={product.sku} />
          <ListRow title="Category" value={product.category} />
          <ListRow title="Unit" value={product.unit} />
        </GroupedSection>

        {/* Guarantees */}
        <GroupedSection header="Guarantees">
          <ListRow sf="storefront.fill" icon="storefront-outline" title="Branch Pickup" subtitle="Inspect your order directly at the store counter" />
          <ListRow sf="clock.fill" icon="time-outline" title="Two-Hour Hold" subtitle="Lock in available stock online and pay in store" />
          <ListRow sf="checkmark.shield.fill" icon="shield-checkmark-outline" title="Trade-Tested Quality" subtitle="Authentic hardware backed by store warranty" />
        </GroupedSection>

        </View>
        </View>

        {/* Related Products */}
        {relatedProducts.length > 0 ? <View style={styles.relatedSection}>
            <SectionHeading title="You may also need" />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.relatedScroll} style={styles.bleedHorizontal}>
              {relatedProducts.map(item => <ProductCard key={item._id} product={item} pictureHeight={172} style={styles.relatedCard} />)}
            </ScrollView>
          </View> : null}
      </ScrollView>

      {/* Bottom Action Bar */}
      <View pointerEvents="box-none" style={[styles.dockWrap, !hasLiquidGlass && [styles.dockSolidWrap, {
      backgroundColor: colors.surface,
      borderTopColor: colors.line
    }], {
      paddingBottom: Math.max(insets.bottom, 14)
    }, wide && {
      paddingHorizontal: gutter
    }]}>
        {hasLiquidGlass ? <GlassSurface style={styles.dock} glassStyle="regular">
            {dockInner}
          </GlassSurface> : <View style={[styles.dockSolidRow, wide && styles.dockWide]}>
            {dockInner}
          </View>}
      </View>

      <BranchPickerModal visible={branchModalOpen} selectedBranchId={branchId} onSelect={setBranchId} onClose={() => setBranchModalOpen(false)} />
    </View>;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1
  },
  scroll: {
    flex: 1
  },
  content: {
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.sm,
    gap: Spacing.xl
  },
  stage: {
    aspectRatio: 1,
    borderRadius: Radii.panel,
    borderCurve: 'continuous',
    overflow: 'hidden'
  },
  titleCard: {
    padding: Spacing.lg,
    borderRadius: Radii.card,
    borderCurve: 'continuous',
    gap: Spacing.xs
  },
  metaLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.md
  },
  priceRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: Spacing.xs,
    marginTop: 4
  },
  priceValue: {
    fontFamily: Fonts.sansBold,
    fontSize: 24,
    lineHeight: 30,
    fontWeight: '700',
    letterSpacing: -0.35
  },
  stockRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.md
  },
  stockDot: {
    width: 8,
    height: 8,
    borderRadius: Radii.pill
  },
  proseBody: {
    padding: Spacing.lg
  },
  relatedSection: {
    gap: Spacing.md
  },
  bleedHorizontal: {
    marginHorizontal: -Spacing.lg
  },
  relatedScroll: {
    paddingHorizontal: Spacing.lg,
    gap: Spacing.md
  },
  relatedCard: {
    width: 172
  },
  half: {
    gap: Spacing.xl
  },
  halfWide: {
    flex: 1
  },
  split: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.xxl
  },
  stageWide: {
    width: '46%'
  },
  dockWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: Spacing.lg
  },
  dockSolidWrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: Spacing.md
  },
  dockSolidRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm
  },
  dockWide: {
    width: 480,
    alignSelf: 'flex-end'
  },
  dock: {
    borderRadius: Radii.pill,
    padding: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm
  },
  stepper: {
    height: 48,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4
  },
  stepBtn: {
    width: 40,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center'
  },
  stepDiv: {
    width: StyleSheet.hairlineWidth,
    height: 16
  },
  stepNum: {
    minWidth: 28,
    textAlign: 'center',
    fontFamily: Fonts.sansSemi,
    fontWeight: '600'
  },
  addBtn: {
    flex: 1,
    height: 48,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.lg
  },
  addBtnText: {
    fontFamily: Fonts.sansSemi,
    fontWeight: '600'
  },
  notFound: {
    flex: 1,
    justifyContent: 'center'
  },
  notFoundBtn: {
    marginTop: Spacing.sm,
    height: 44,
    paddingHorizontal: Spacing.xl,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  webBack: {
    width: 40,
    height: 40,
    marginRight: Spacing.md,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  webCartBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative'
  },
  webBadge: {
    position: 'absolute',
    top: 2,
    right: 0,
    minWidth: 16,
    height: 16,
    borderRadius: Radii.pill,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center'
  },
  webBadgeText: {
    fontFamily: Fonts.sansBold,
    fontSize: 10,
    fontWeight: '700'
  }
});
