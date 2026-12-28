import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BranchPickerModal } from '@/components/BranchPickerModal';
import { PickupSchedulePicker } from '@/components/PickupSchedulePicker';
import { ProductVisual } from '@/components/ProductVisual';
import { ReservationReceiptCard } from '@/components/ReservationReceiptCard';
import { Button } from '@/components/ui/Button';
import { EmptyState, GroupedSection, ListRow } from '@/components/ui/Grouped';
import { Icon } from '@/components/ui/Icon';
import { Rise, Swap } from '@/components/ui/Moves';
import { Paper, PaperLine } from '@/components/ui/Paper';
import { Sheet } from '@/components/ui/Sheet';
import { Stepper } from '@/components/ui/Stepper';
import { Radii, Type } from '@/constants/theme';
import { formatPrice, getBranchById, getCatalogForBranch, splitName } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { ask } from '@/lib/ask';
import { haptics } from '@/lib/haptics';
import { formatPickupTime, pickupError, pickupToIso } from '@/lib/pickupSchedule';
import { useReservationCart } from '@/store/cartStore';
import { computeReservedStockMap, useReservationsStore } from '@/store/reservationsStore';

export function CartModal() {
  const insets = useSafeAreaInsets();
  const {
    colors
  } = useShopTheme();

  const open = useReservationCart(s => s.open);
  const draft = useReservationCart(s => s.draft);
  const branchId = useReservationCart(s => s.branchId);
  const setBranchId = useReservationCart(s => s.setBranchId);
  const setPickupSchedule = useReservationCart(s => s.setPickupSchedule);
  const close = useReservationCart(s => s.close);
  const clear = useReservationCart(s => s.clear);
  const changeQuantity = useReservationCart(s => s.changeQuantity);
  const completeReservation = useReservationCart(s => s.completeReservation);
  const reservations = useReservationsStore(s => s.records);
  const createReservation = useReservationsStore(s => s.createReservation);

  const pickupName = useReservationCart(s => s.pickupName);
  const phone = useReservationCart(s => s.phone);
  const setPickupDetails = useReservationCart(s => s.setPickupDetails);
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState(null);
  const [sending, setSending] = useState(false);
  const [branchPickerOpen, setBranchPickerOpen] = useState(false);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    if (!open) return;
    const immediate = setTimeout(() => setNow(Date.now()), 0);
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => {
      clearTimeout(immediate);
      clearInterval(timer);
    };
  }, [open]);

  const reservedMap = useMemo(() => computeReservedStockMap(reservations), [reservations]);
  const catalogProducts = useMemo(() => getCatalogForBranch(branchId, reservedMap), [branchId, reservedMap]);
  const productMap = useMemo(() => new Map(catalogProducts.map(p => [p._id, p])), [catalogProducts]);

  const items = draft?.items ?? [];
  const selectedBranch = getBranchById(branchId);
  const lines = items.map(item => {
    const product = productMap.get(item.productId) || null;
    const unitPrice = Number(product?.sellingPrice ?? item.unitPrice);
    const available = branchId ? product?.availableQuantity ?? 0 : null;
    const issue = Boolean(branchId && (!product || item.quantity > (available ?? 0)));
    return {
      ...item,
      product,
      unitPrice,
      available,
      issue,
      total: Number((unitPrice * item.quantity).toFixed(2))
    };
  });

  const total = lines.reduce((sum, item) => sum + item.total, 0);
  const pickupDate = draft?.pickupDate || '';
  const pickupTime = draft?.pickupTime || '';
  const scheduleError = pickupError(pickupDate, pickupTime, now);
  const canReserve = Boolean(selectedBranch) && lines.length > 0 && lines.length <= 50 && lines.every(item => !item.issue && item.quantity > 0) && pickupName.trim().length > 0 && !scheduleError;

  function closeCart() {
    setConfirmation(null);
    setError('');
    close();
  }

  function continueShopping() {
    closeCart();
    router.push('/products');
  }

  function viewReservations() {
    closeCart();
    router.push('/reservations');
  }

  async function promptClear() {
    haptics.tap();
    if (!await ask({ title: 'Empty your bag?', message: 'This takes everything out of it.', yes: 'Empty bag' })) return;
    haptics.warning();
    clear();
  }

  async function handleReserve() {
    if (sending) return;
    setError('');
    if (!selectedBranch) {
      setError('Choose a pickup branch.');
      return;
    }
    const schedProblem = pickupError(pickupDate, pickupTime);
    if (schedProblem) {
      setError(schedProblem);
      return;
    }
    if (!pickupName.trim()) {
      setError('Enter a pickup name.');
      return;
    }
    const pickupAtIso = pickupToIso(pickupDate, pickupTime);
    if (!pickupAtIso) {
      setError('Choose a valid pickup date and time.');
      return;
    }
    setSending(true);
    try {
      const submitted = lines.map(line => ({
        productId: line.productId,
        quantity: line.quantity
      }));
      const reservation = await createReservation({
        branchId: selectedBranch._id,
        customerName: pickupName,
        customerPhone: phone,
        pickupAt: pickupAtIso,
        items: submitted
      });
      completeReservation(submitted);
      haptics.success();
      setConfirmation(reservation);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Your reservation could not be confirmed. Please try again.');
    }
    setSending(false);
  }

  const count = lines.reduce((sum, item) => sum + item.quantity, 0);
  const next = !selectedBranch ? 'Choose a branch' : lines.some(l => l.issue) ? 'Check the stock' : scheduleError ? 'Choose a pickup time' : !pickupName.trim() ? 'Enter your name' : `Reserve ${count} ${count === 1 ? 'item' : 'items'}`;
  const footer = { backgroundColor: colors.background, borderTopColor: colors.line, paddingBottom: Math.max(insets.bottom, 16) };

  return <Sheet
      visible={open}
      title={confirmation ? 'Reserved' : 'Your bag'}
      onClose={closeCart}
      drawer
      start={!confirmation && items.length > 0 ? <Pressable onPress={promptClear} accessibilityRole="button" style={styles.emptyBag}><Text style={[Type.subhead, Type.medium, { color: colors.muted }]}>Empty bag</Text></Pressable> : null}
    >
      {confirmation ? <>
          <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
            <View style={styles.done}>
              <Rise by={0} grow={0.5} delay={80} style={[styles.tick, { backgroundColor: colors.success }]}><Icon sf="checkmark" ion="checkmark" size={24} strokeWidth={2.4} color={colors.background} /></Rise>
              <Text style={[Type.body, styles.doneText, { color: colors.ink }]}>Pick it up {formatPickupTime(confirmation.pickupAt)}, at {confirmation.branch.name}. Show this number at the counter.</Text>
            </View>
            <Rise by={24} delay={160}><ReservationReceiptCard reservation={confirmation} /></Rise>
          </ScrollView>
          <View style={[styles.footer, footer]}>
            <Button title="Keep shopping" quiet onPress={continueShopping} style={styles.half} />
            <Button title="See pickups" onPress={viewReservations} style={styles.half} />
          </View>
        </> : items.length > 0 ? <>
          <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
            <Paper>
              {lines.map((item, i) => {
                const { title, detail } = splitName(item.product?.name || item.name);
                return <View key={item.productId}>
                    <View style={[styles.item, i > 0 && styles.nextItem]}>
                      <View style={[styles.thumb, { backgroundColor: colors.studio }]}>
                        {item.product ? <ProductVisual product={item.product} icon={28} /> : <Icon sf="shippingbox" ion="cube-outline" size={24} color={colors.muted} />}
                      </View>
                      <View style={styles.itemCopy}>
                        <View style={styles.itemTop}>
                          <View style={styles.itemName}>
                            <Text style={[Type.subhead, Type.semi, { color: colors.ink }]} numberOfLines={3}>{title}</Text>
                            <Text style={[Type.footnote, { color: colors.muted }]}>{[detail, `${formatPrice(item.unitPrice)} / ${item.product?.unit || item.unit || 'unit'}`].filter(Boolean).join(', ')}</Text>
                          </View>
                          <Swap id={item.total}><Text style={[Type.subhead, Type.semi, { color: colors.ink }]}>{formatPrice(item.total)}</Text></Swap>
                        </View>
                        <View style={styles.itemBottom}>
                          <Text style={[Type.footnote, Type.medium, styles.stock, { color: item.issue ? colors.danger : colors.muted }]}>
                            {item.available === null ? '' : !item.product ? 'No longer sold' : item.available === 0 ? 'Out of stock at this branch' : item.issue ? `Only ${item.available} left` : `${item.available} in stock`}
                          </Text>
                          <Stepper value={item.quantity} removes name={item.name} max={Math.min(9999, item.available ?? 9999)} onChange={value => changeQuantity(item.productId, value)} />
                        </View>
                      </View>
                    </View>
                    <PaperLine />
                  </View>;
              })}
              <View style={styles.total}>
                <Text style={[Type.body, { color: colors.muted }]}>Pay at the counter</Text>
                <Swap id={total}><Text style={[Type.title1, { color: colors.ink }]}>{formatPrice(total)}</Text></Swap>
              </View>
            </Paper>

            <GroupedSection header="Pickup">
              <ListRow sf="mappin.and.ellipse" icon="location-outline" title={selectedBranch ? selectedBranch.name : 'Choose a branch'} subtitle={selectedBranch ? selectedBranch.address : 'To see its stock and reserve'} chevron onPress={() => {
                haptics.tap();
                setBranchPickerOpen(true);
              }} />
              <PickupSchedulePicker date={pickupDate} time={pickupTime} now={now} onChange={(d, t) => {
                setPickupSchedule(d, t);
                setError('');
              }} />
            </GroupedSection>

            <GroupedSection header="Your details" footer="No account needed. Your name, phone and reservations are kept on this device for next time.">
              <View style={styles.inputRow}>
                <Text style={[Type.body, styles.inputLabel, { color: colors.muted }]}>Name</Text>
                <TextInput style={[Type.body, styles.input, { color: colors.ink }]} accessibilityLabel="Name for the pickup" placeholder="Who picks it up" placeholderTextColor={colors.tertiary} value={pickupName} onChangeText={v => {
                  setPickupDetails({ pickupName: v });
                  setError('');
                }} maxLength={100} autoComplete="name" returnKeyType="next" />
              </View>
              <View style={styles.inputRow}>
                <Text style={[Type.body, styles.inputLabel, { color: colors.muted }]}>Phone</Text>
                <TextInput style={[Type.body, styles.input, { color: colors.ink }]} accessibilityLabel="Phone, optional" placeholder="Optional" placeholderTextColor={colors.tertiary} keyboardType="phone-pad" autoComplete="tel" value={phone} onChangeText={v => setPickupDetails({ phone: v })} maxLength={30} />
              </View>
            </GroupedSection>
          </ScrollView>

          <View style={[styles.footerStack, footer]}>
            {error ? <Text accessibilityRole="alert" style={[Type.subhead, styles.error, { color: colors.danger, backgroundColor: colors.dangerSoft }]}>{error}</Text> : null}
            <View style={styles.footerRow}>
              <View>
                <Text style={[Type.footnote, { color: colors.muted }]}>Total</Text>
                <Swap id={total}><Text style={[Type.title3, { color: colors.ink }]}>{formatPrice(total)}</Text></Swap>
              </View>
              <Button title={sending ? 'Reserving' : next} disabled={!canReserve || sending} onPress={handleReserve} style={styles.reserve} />
            </View>
          </View>
        </> : <View style={styles.empty}>
          <EmptyState sf="bag" icon="bag-outline" title="Nothing here yet" message="Add something and we hold it at your branch" action={<View style={styles.emptyActions}>
              <Button title="Browse products" onPress={continueShopping} />
              <Pressable onPress={viewReservations} hitSlop={8} accessibilityRole="button" style={styles.quiet}><Text style={[Type.subhead, Type.medium, { color: colors.link }]}>See your pickups</Text></Pressable>
            </View>} />
        </View>}

      <BranchPickerModal visible={branchPickerOpen} selectedBranchId={branchId} onSelect={next => {
        setBranchId(next);
        setError('');
      }} onClose={() => setBranchPickerOpen(false)} />
    </Sheet>;
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32, gap: 28 },
  item: { flexDirection: 'row', gap: 12, paddingBottom: 16 },
  nextItem: { paddingTop: 16 },
  thumb: { width: 72, height: 72, borderRadius: Radii.cardSm, borderCurve: 'continuous', overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  itemCopy: { flex: 1, gap: 8 },
  itemTop: { flexDirection: 'row', gap: 12 },
  itemName: { flex: 1, gap: 2 },
  itemBottom: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stock: { flex: 1 },
  total: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', paddingTop: 16 },
  inputRow: { minHeight: 52, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 12 },
  inputLabel: { width: 60 },
  input: { flex: 1, minHeight: 52, outlineStyle: 'none' },
  footer: { flexDirection: 'row', gap: 12, borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 16, paddingTop: 12 },
  footerStack: { gap: 12, borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 16, paddingTop: 12 },
  footerRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  reserve: { flex: 1, paddingHorizontal: 12 },
  emptyBag: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  half: { flex: 1, paddingHorizontal: 12 },
  error: { paddingHorizontal: 12, paddingVertical: 10, borderRadius: Radii.cardSm, overflow: 'hidden' },
  empty: { flex: 1, justifyContent: 'center' },
  emptyActions: { marginTop: 8, gap: 4, alignItems: 'center' },
  quiet: { minHeight: 44, justifyContent: 'center' },
  done: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  doneText: { flex: 1 },
  tick: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' }
});
