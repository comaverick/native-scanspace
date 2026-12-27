import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { Link, router, Stack, useLocalSearchParams } from 'expo-router';
import ShareIcon from '@expo/material-symbols/share.xml';
import ShoppingCartIcon from '@expo/material-symbols/shopping_cart.xml';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PaintDots } from '@/components/PaintDots';
import { PaintedRoom } from '@/components/PaintedRoom';
import { ProductCard } from '@/components/ProductCard';
import { ProductVisual } from '@/components/ProductVisual';
import { WebTopBar } from '@/components/WebTopBar';
import { Button } from '@/components/ui/Button';
import { GlassSurface, hasLiquidGlass } from '@/components/ui/GlassSurface';
import { EmptyState, SectionHeading } from '@/components/ui/Grouped';
import { Icon } from '@/components/ui/Icon';
import { ShelfLabel } from '@/components/ui/ShelfLabel';
import { Stepper } from '@/components/ui/Stepper';
import { Radii, Type } from '@/constants/theme';
import { branchLabel, distinctPaints, formatPrice, getBranchStock, getCatalogForBranch, getProductById, splitName, STORE_BRANCHES } from '@/data/catalog';
import { useScanSpaceStore } from '@/features/scanspace/store';
import { usePage } from '@/hooks/use-page';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { useReservationCart } from '@/store/cartStore';
import { computeReservedStockMap, useReservationsStore } from '@/store/reservationsStore';

export default function ProductDetailsScreen() {
  const { id } = useLocalSearchParams();
  const { width, wide, desktop, side, page } = usePage();
  const insets = useSafeAreaInsets();
  const { colors } = useShopTheme();

  const branchId = useReservationCart(s => s.branchId);
  const setBranchId = useReservationCart(s => s.setBranchId);
  const addItem = useReservationCart(s => s.addItem);
  const showCart = useReservationCart(s => s.show);
  const draft = useReservationCart(s => s.draft);
  const reservations = useReservationsStore(s => s.records);
  const wantProduct = useScanSpaceStore(s => s.wantProduct);

  const [wanted, setWanted] = useState(1);
  const [added, setAdded] = useState(false);
  const addedTimer = useRef(null);
  useEffect(() => () => clearTimeout(addedTimer.current), []);

  const reservedMap = useMemo(() => computeReservedStockMap(reservations), [reservations]);
  const product = useMemo(() => id ? getProductById(id, branchId, reservedMap) : undefined, [id, branchId, reservedMap]);
  const isPaint = product?.scanSpace?.materialType === 'paint' && Boolean(product.scanSpace.color);
  const paints = useMemo(() => isPaint ? distinctPaints(getCatalogForBranch(branchId, reservedMap), product) : [], [isPaint, product, branchId, reservedMap]);
  const related = useMemo(() => {
    if (!product) return [];
    const others = getCatalogForBranch(branchId, reservedMap).filter(p => p._id !== product._id);
    const alike = others.filter(p => p.category === product.category);
    return (alike.length ? alike : others).slice(0, wide ? 5 : 6);
  }, [product, branchId, reservedMap, wide]);

  const soldOut = Boolean(branchId && product?.availableQuantity === 0);
  const most = branchId && product?.availableQuantity > 0 ? product.availableQuantity : 99;
  const quantity = Math.min(wanted, most);
  const cartCount = draft?.items?.reduce((sum, item) => sum + Number(item.quantity || 0), 0) || 0;

  function addToBag() {
    if (!product || soldOut) return;
    haptics.success();
    addItem({ id: product._id, name: product.name, price: product.sellingPrice, unit: product.unit }, quantity, false);
    setAdded(true);
    clearTimeout(addedTimer.current);
    addedTimer.current = setTimeout(() => setAdded(false), 1800);
  }

  async function share() {
    if (!product) return;
    haptics.tap();
    try {
      await Share.share({ title: product.name, message: `${product.name} (${product.sku}), ${formatPrice(product.sellingPrice)} / ${product.unit} at Multirays` });
    } catch {
      // Sharing was cancelled
    }
  }

  const topBar = Platform.OS === 'web'
    ? <Stack.Screen options={{ title: product ? splitName(product.name).title : 'Product', headerTransparent: !desktop && Boolean(product), header: () => <WebTopBar back over={Boolean(product)} /> }} />
    : <Stack.Toolbar placement="right" tintColor={colors.ink}>
        {product ? <Stack.Toolbar.Button icon={process.env.EXPO_OS === 'ios' ? 'square.and.arrow.up' : ShareIcon} onPress={() => void share()} accessibilityLabel="Share product" /> : null}
        <Stack.Toolbar.Button
          icon={process.env.EXPO_OS === 'ios' ? 'bag' : ShoppingCartIcon}
          onPress={() => {
            haptics.tap();
            showCart();
          }}
          accessibilityLabel={`Your bag, ${cartCount} items`}
        >
          {cartCount > 0 ? <Stack.Toolbar.Badge style={{ backgroundColor: colors.tool, color: colors.onTool }}>{cartCount > 99 ? '99+' : String(cartCount)}</Stack.Toolbar.Badge> : null}
        </Stack.Toolbar.Button>
      </Stack.Toolbar>;

  if (!product) {
    return <>
        {topBar}
        <View style={[styles.missing, { backgroundColor: colors.background }]}>
          <EmptyState title="Product not found" message="The shop no longer lists it" action={<Button title="See all products" small onPress={() => router.navigate('/products')} />} />
        </View>
      </>;
  }

  const { title, detail } = splitName(product.name);
  const picture = isPaint
    ? <PaintedRoom color={product.scanSpace.color} label={`Living room with its wall in ${title}`} style={styles.fill} />
    : <ProductVisual product={product} icon={wide ? 120 : 96} />;
  const buy = <>
      <Stepper value={quantity} onChange={setWanted} max={most} disabled={soldOut} height={52} />
      <Button title={added ? 'In your bag' : soldOut ? `Out of stock at ${branchLabel(STORE_BRANCHES.find(b => b._id === branchId))}` : `Add ${formatPrice(product.sellingPrice * quantity)}`} sf={added ? 'checkmark' : undefined} icon="checkmark" done={added} disabled={soldOut} onPress={addToBag} style={styles.addButton} />
    </>;

  const details = <View style={[styles.details, wide && styles.detailsWide]}>
      <ShelfLabel price={product.sellingPrice} unit={product.unit} big />
      <View style={styles.names}>
        <Text accessibilityRole="header" style={[Type.title1, wide && styles.nameWide, { color: colors.ink }]}>{title}</Text>
        {detail ? <Text style={[Type.body, { color: colors.muted }]}>{detail}</Text> : null}
      </View>

      {paints.length > 1 ? <PaintDots
          paints={paints}
          chosenColor={product.scanSpace.color}
          onChoose={paint => {
            setWanted(1);
            setAdded(false);
            router.setParams({ id: paint._id });
          }}
        /> : null}

      <View style={[styles.branches, { backgroundColor: colors.surface }]} accessibilityRole="radiogroup" accessibilityLabel="Pickup branch">
        {STORE_BRANCHES.map((branch, i) => {
          const chosen = branch._id === branchId;
          const left = getBranchStock(product, branch._id, reservedMap);
          return <Pressable
              key={branch._id}
              onPress={() => {
                if (chosen) return;
                haptics.select();
                setBranchId(branch._id);
              }}
              accessibilityRole="radio"
              accessibilityState={{ checked: chosen }}
              accessibilityLabel={`${branch.name}, ${left} in stock`}
              style={({ pressed }) => [styles.branch, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line }, pressed && { opacity: 0.6 }]}
            >
              <View style={[styles.radio, { borderColor: chosen ? colors.tool : colors.fillStrong }]}>{chosen ? <View style={[styles.radioDot, { backgroundColor: colors.tool }]} /> : null}</View>
              <Text style={[Type.body, styles.branchName, chosen && Type.semi, { color: chosen ? colors.ink : colors.muted }]} numberOfLines={1}>{branch.name}</Text>
              <Text style={[Type.body, Type.semi, { color: left === 0 ? colors.danger : chosen ? colors.ink : colors.muted }]}>{left === 0 ? 'Out of stock' : `${left} left`}</Text>
            </Pressable>;
        })}
      </View>

      {wide ? <View style={styles.buyWide}>{buy}</View> : null}

      <Text style={[Type.body, { color: colors.ink }]}>{product.description}</Text>

      {product.scanSpace?.enabled ? <Pressable
          onPress={() => {
            haptics.tap();
            wantProduct(product._id);
            router.push('/scanspace');
          }}
          accessibilityRole="button"
          style={({ pressed }) => [styles.scan, { backgroundColor: colors.accentSoft, opacity: pressed ? 0.7 : 1 }]}
        >
          <Icon sf="viewfinder" ion="scan-outline" size={24} strokeWidth={1.6} color={colors.link} />
          <View style={styles.scanCopy}>
            <Text style={[Type.headline, { color: colors.ink }]}>{product.scanSpace.materialType === 'object' ? 'See it in your own room' : isPaint ? 'Try it on your own wall' : 'Try it on your own floor'}</Text>
            <Text style={[Type.subhead, { color: colors.muted }]}>Choose one of your rooms or scan a new one</Text>
          </View>
          <Icon sf="chevron.right" ion="chevron-forward" size={18} strokeWidth={1.7} color={colors.link} />
        </Pressable> : null}

      <Text style={[Type.subhead, { color: colors.muted }]}>{[product.brand, product.sku].filter(Boolean).join(', ')}{'\n'}Pay at the counter, where the final price is checked. We hold your order until two hours after your pickup time.</Text>
    </View>;

  return <View style={[styles.screen, { backgroundColor: colors.background }]}>
      {topBar}

      <ScrollView contentInsetAdjustmentBehavior={wide ? 'automatic' : 'never'} contentContainerStyle={{ paddingBottom: wide ? 64 : Math.max(insets.bottom, 16) + 104 }} showsVerticalScrollIndicator={false}>
        {wide ? <View style={[page, styles.wide]}>
            {desktop ? <Text style={[Type.subhead, { color: colors.muted }]}>
                <Link href="/products" style={{ color: colors.link }}>Products</Link>  /  <Link href={{ pathname: '/products', params: { category: product.category } }} style={{ color: colors.link }}>{product.category}</Link>
              </Text> : null}
            <View style={styles.split}>
              <View style={styles.pictureWide}>{picture}</View>
              {details}
            </View>
          </View> : <>
            <View style={{ height: Math.min(width * 1.04, 520) }}>{picture}</View>
            <View style={styles.under}>{details}</View>
          </>}

        {related.length > 0 ? <View style={[styles.related, wide && [page, styles.relatedWide]]}>
            <View style={wide ? undefined : { paddingHorizontal: side }}><SectionHeading title="You may also need" /></View>
            {wide ? <View style={styles.relatedRow}>{related.map(item => <ProductCard key={item._id} product={item} style={styles.relatedCell} />)}</View>
              : <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: side, paddingBottom: 4, gap: 12 }}>
                {related.map(item => <ProductCard key={item._id} product={item} style={styles.relatedCard} />)}
              </ScrollView>}
          </View> : null}
      </ScrollView>

      {wide ? null : <View style={[styles.dock, { paddingBottom: Math.max(insets.bottom, 16) }, !hasLiquidGlass && [styles.dockSolid, { backgroundColor: colors.bar, borderTopColor: colors.line }], !hasLiquidGlass && Platform.OS === 'android' && { backgroundColor: colors.surface }]}>
          {hasLiquidGlass ? <GlassSurface style={styles.dockGlass}>{buy}</GlassSurface> : <View style={styles.dockRow}>{buy}</View>}
        </View>}
    </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  fill: { width: '100%', height: '100%' },
  under: { marginTop: -24, paddingHorizontal: 16 },
  details: { gap: 24 },
  detailsWide: { flex: 1, gap: 24 },
  names: { gap: 4 },
  nameWide: { fontSize: 34, lineHeight: 40 },
  branches: { borderRadius: Radii.card, borderCurve: 'continuous', paddingHorizontal: 16 },
  branch: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 12 },
  branchName: { flex: 1 },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  radioDot: { width: 10, height: 10, borderRadius: 5 },
  scan: { minHeight: 72, borderRadius: Radii.card, borderCurve: 'continuous', paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 16 },
  scanCopy: { flex: 1, gap: 2 },
  related: { gap: 16, paddingTop: 40 },
  relatedWide: { paddingTop: 64, paddingBottom: 0 },
  relatedRow: { flexDirection: 'row', gap: 12 },
  relatedCell: { flex: 1 },
  relatedCard: { width: 172 },
  wide: { paddingTop: 16, paddingBottom: 0, gap: 20 },
  split: { flexDirection: 'row', alignItems: 'flex-start', gap: 48 },
  pictureWide: { width: '52%', aspectRatio: 1, borderRadius: Radii.panel, borderCurve: 'continuous', overflow: 'hidden' },
  buyWide: { flexDirection: 'row', gap: 12 },
  dock: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 16 },
  dockSolid: { paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, backdropFilter: 'blur(20px) saturate(1.6)', WebkitBackdropFilter: 'blur(20px) saturate(1.6)' },
  dockGlass: { borderRadius: Radii.pill, padding: 8, flexDirection: 'row', alignItems: 'center', gap: 8 },
  dockRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  addButton: { flex: 1, paddingHorizontal: 12 },
  missing: { flex: 1, justifyContent: 'center' }
});
