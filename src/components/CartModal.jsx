import React, { useEffect, useMemo, useState } from 'react';
import { Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BranchPickerModal } from '@/components/BranchPickerModal';
import { PickupSchedulePicker } from '@/components/PickupSchedulePicker';
import { ProductVisual } from '@/components/ProductVisual';
import { ReservationReceiptCard } from '@/components/ReservationReceiptCard';
import { EmptyState, GroupedSection, ListRow } from '@/components/ui/Grouped';
import { Icon } from '@/components/ui/Icon';
import { PressableScale } from '@/components/ui/PressableScale';
import { Radii, Spacing, Type } from '@/constants/theme';
import { formatPrice, getBranchById, getCatalogForBranch } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { pickupError, pickupToIso } from '@/lib/pickupSchedule';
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

  const [pickupName, setPickupName] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState(null);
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

  function promptClear() {
    haptics.tap();
    if (Platform.OS === 'web') {
      clear();
      return;
    }
    Alert.alert('Clear Cart?', 'Remove all items from your reservation cart?', [{
      text: 'Cancel',
      style: 'cancel'
    }, {
      text: 'Clear All',
      style: 'destructive',
      onPress: () => {
        haptics.warning();
        clear();
      }
    }]);
  }

  function handleReserve() {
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
    try {
      const submitted = lines.map(line => ({
        productId: line.productId,
        quantity: line.quantity
      }));
      const reservation = createReservation({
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
  }

  return <Modal visible={open} animationType="slide" presentationStyle="pageSheet" onRequestClose={closeCart}>
      <KeyboardAvoidingView style={[styles.shell, {
      backgroundColor: colors.background,
      paddingTop: Platform.OS === 'ios' ? 10 : insets.top
    }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {Platform.OS === 'ios' && <View style={[styles.grabber, {
        backgroundColor: colors.fillStrong
      }]} />}

        {/* Minimal Native Sheet Header */}
        <View style={[styles.navBar, {
        borderBottomColor: colors.line
      }]}>
          <View style={styles.navSide}>
            {!confirmation && items.length > 0 ? <Pressable onPress={promptClear} hitSlop={10}>
                <Text style={[Type.subhead, {
              color: colors.danger,
              fontWeight: '500'
            }]}>Clear</Text>
              </Pressable> : null}
          </View>
          <Text style={[Type.headline, {
          color: colors.ink
        }]}>
            {confirmation ? 'Reserved' : 'Reservation Cart'}
          </Text>
          <Pressable onPress={closeCart} hitSlop={10} style={[styles.navSide, styles.navRight]}>
            <Text style={[Type.subhead, {
            color: colors.accent,
            fontWeight: '600'
          }]}>Done</Text>
          </Pressable>
        </View>

        {confirmation ? <>
            <ScrollView contentContainerStyle={styles.bodyContent} showsVerticalScrollIndicator={false}>
              <View style={styles.confirmHero}>
                <Icon sf="checkmark.circle.fill" ion="checkmark-circle" size={48} color={colors.success} />
                <Text style={[Type.title2, {
              color: colors.ink,
              textAlign: 'center'
            }]}>
                  Your Items Are Reserved
                </Text>
                <Text style={[Type.subhead, {
              color: colors.muted,
              textAlign: 'center',
              maxWidth: 300
            }]}>
                  Show this pickup reference at your branch counter before the hold expires.
                </Text>
              </View>

              <ReservationReceiptCard reservation={confirmation} />
            </ScrollView>

            <View style={[styles.footer, {
          backgroundColor: colors.background,
          borderTopColor: colors.line,
          paddingBottom: Math.max(insets.bottom, 16)
        }]}>
              <PressableScale haptic onPress={viewReservations} style={[styles.primaryBtn, {
            backgroundColor: colors.accent
          }]}>
                <Text style={[Type.headline, {
              color: colors.onAccent
            }]}>View Pickups</Text>
              </PressableScale>
              <Pressable onPress={continueShopping} style={styles.secondaryBtn}>
                <Text style={[Type.subhead, {
              color: colors.accent,
              fontWeight: '600'
            }]}>Continue Shopping</Text>
              </Pressable>
            </View>
          </> : items.length > 0 ? <>
            <ScrollView contentContainerStyle={styles.bodyContent} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
              {/* Pickup Branch */}
              <GroupedSection header="Pickup Branch" footer="Available stock is held at your chosen branch once reserved." separatorInset={36}>
                <ListRow sf="mappin.and.ellipse" icon="location-outline" iconColor={colors.accent} title={selectedBranch ? selectedBranch.name : 'Choose a Branch'} subtitle={selectedBranch ? `${selectedBranch.address} · ${selectedBranch.phone}` : 'Required to check stock and reserve'} value={selectedBranch?.code} chevron onPress={() => {
              haptics.tap();
              setBranchPickerOpen(true);
            }} />
              </GroupedSection>

              {/* Pickup Schedule */}
              <GroupedSection header="Pickup Schedule" footer="Choose a time within 7 days. Holds expire two hours after pickup time.">
                <PickupSchedulePicker date={pickupDate} time={pickupTime} now={now} onChange={(d, t) => {
              setPickupSchedule(d, t);
              setError('');
            }} />
              </GroupedSection>

              {/* Cart Items */}
              <GroupedSection header={`Items · ${items.length}`} separatorInset={72}>
                {lines.map(item => {
              const atMax = item.quantity >= 9999 || item.available !== null && item.quantity >= item.available;
              return <View key={item.productId} style={styles.cartRow}>
                      <View style={[styles.thumb, {
                  backgroundColor: colors.imageBackdrop
                }]}>
                        {item.product ? <ProductVisual product={item.product} size={28} /> : <Icon sf="cube" ion="cube-outline" size={22} color={colors.muted} />}
                      </View>

                      <View style={styles.itemCopy}>
                        <Text style={[Type.subhead, styles.itemName, {
                    color: colors.ink
                  }]} numberOfLines={2}>
                          {item.product?.name || item.name}
                        </Text>
                        <Text style={[Type.caption, {
                    color: colors.muted
                  }]}>
                          {formatPrice(item.unitPrice)} / {item.product?.unit || item.unit || 'unit'}
                        </Text>
                        {item.available !== null ? <Text style={[Type.caption, {
                    color: item.issue ? colors.danger : colors.success,
                    fontWeight: '500'
                  }]}>
                            {!item.product ? 'No longer available' : item.available === 0 ? 'Out of stock at this branch' : item.issue ? `Only ${item.available} available` : `${item.available} in stock`}
                          </Text> : null}

                        <View style={styles.itemControls}>
                          <View style={[styles.qtyPill, {
                      backgroundColor: colors.surface
                    }]}>
                            <Pressable onPress={() => {
                        haptics.select();
                        changeQuantity(item.productId, item.quantity - 1);
                      }} accessibilityLabel={`Decrease quantity of ${item.name}`} style={styles.qtyBtn}>
                              <Icon sf={item.quantity === 1 ? 'trash' : 'minus'} ion={item.quantity === 1 ? 'trash-outline' : 'remove'} size={13} color={item.quantity === 1 ? colors.danger : colors.ink} />
                            </Pressable>
                            <Text style={[Type.subhead, styles.qtyNum, {
                        color: colors.ink
                      }]}>{item.quantity}</Text>
                            <Pressable disabled={atMax} onPress={() => {
                        haptics.select();
                        changeQuantity(item.productId, item.quantity + 1);
                      }} accessibilityLabel={`Increase quantity of ${item.name}`} style={styles.qtyBtn}>
                              <Icon sf="plus" ion="add" size={13} color={atMax ? colors.tertiary : colors.ink} />
                            </Pressable>
                          </View>

                          <Text style={[Type.subhead, styles.itemTotal, {
                      color: colors.ink
                    }]}>
                            {formatPrice(item.total)}
                          </Text>
                        </View>
                      </View>

                      <Pressable onPress={() => {
                  haptics.warning();
                  changeQuantity(item.productId, 0);
                }} hitSlop={8} accessibilityLabel={`Remove ${item.name}`} style={styles.removeBtn}>
                        <Icon sf="xmark" ion="close" size={15} color={colors.tertiary} />
                      </Pressable>
                    </View>;
            })}
              </GroupedSection>

              {/* Pickup Details */}
              <GroupedSection header="Pickup Details" footer="Reservations are saved on this device — no sign-in required.">
                <View style={styles.inputRow}>
                  <Text style={[Type.subhead, styles.inputLabel, {
                color: colors.muted
              }]}>Name</Text>
                  <TextInput style={[Type.body, styles.inputField, {
                color: colors.ink
              }]} placeholder="Full name for pickup" placeholderTextColor={colors.tertiary} value={pickupName} onChangeText={v => {
                setPickupName(v);
                setError('');
              }} maxLength={100} returnKeyType="next" />
                </View>
                <View style={styles.inputRow}>
                  <Text style={[Type.subhead, styles.inputLabel, {
                color: colors.muted
              }]}>Phone</Text>
                  <TextInput style={[Type.body, styles.inputField, {
                color: colors.ink
              }]} placeholder="Optional (09XX XXX XXXX)" placeholderTextColor={colors.tertiary} keyboardType="phone-pad" value={phone} onChangeText={setPhone} maxLength={30} />
                </View>
              </GroupedSection>
            </ScrollView>

            {/* Clean Bottom Checkout Bar */}
            <View style={[styles.footer, {
          backgroundColor: colors.background,
          borderTopColor: colors.line,
          paddingBottom: Math.max(insets.bottom, 16)
        }]}>
              <View style={styles.totalRow}>
                <View>
                  <Text style={[Type.caption, {
                color: colors.muted
              }]}>Estimated Total</Text>
                  <Text style={[Type.caption, {
                color: colors.tertiary
              }]}>Pay at branch pickup</Text>
                </View>
                <Text style={[Type.title2, {
              color: colors.ink
            }]}>{formatPrice(total)}</Text>
              </View>

              {Boolean(error) && <View style={[styles.errorBanner, {
            backgroundColor: colors.dangerSoft
          }]}>
                  <Text style={[Type.footnote, {
              color: colors.danger,
              fontWeight: '500'
            }]}>{error}</Text>
                </View>}

              <PressableScale disabled={!canReserve} onPress={handleReserve} style={[styles.primaryBtn, {
            backgroundColor: colors.accent
          }]}>
                <Text style={[Type.headline, {
              color: colors.onAccent
            }]} numberOfLines={1}>
                  {!selectedBranch ? 'Choose a Pickup Branch' : lines.some(l => l.issue) ? 'Check Branch Stock' : scheduleError ? 'Choose Date & Time' : !pickupName.trim() ? 'Enter Pickup Name' : `Reserve at ${selectedBranch.code}`}
                </Text>
              </PressableScale>
            </View>
          </> : <View style={styles.emptyWrap}>
            <EmptyState sf="bag" icon="bag-outline" title="Your Cart Is Empty" message="Browse tools, paint, and supplies to reserve stock at your branch." action={<View style={styles.emptyActions}>
                  <PressableScale haptic onPress={continueShopping} style={[styles.primaryBtn, {
            backgroundColor: colors.accent,
            paddingHorizontal: 28
          }]}>
                    <Text style={[Type.headline, {
              color: colors.onAccent
            }]}>Browse Products</Text>
                  </PressableScale>
                  <Pressable onPress={viewReservations} style={styles.secondaryBtn}>
                    <Text style={[Type.subhead, {
              color: colors.accent,
              fontWeight: '600'
            }]}>View Pickups</Text>
                  </Pressable>
                </View>} />
          </View>}

        <BranchPickerModal visible={branchPickerOpen} selectedBranchId={branchId} onSelect={next => {
        setBranchId(next);
        setError('');
      }} onClose={() => setBranchPickerOpen(false)} />
      </KeyboardAvoidingView>
    </Modal>;
}

const styles = StyleSheet.create({
  shell: {
    flex: 1
  },
  grabber: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: Radii.pill,
    marginBottom: 6
  },
  navBar: {
    height: 48,
    paddingHorizontal: Spacing.xl,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  navSide: {
    width: 68
  },
  navRight: {
    alignItems: 'flex-end'
  },
  bodyContent: {
    padding: Spacing.xl,
    paddingBottom: 32,
    gap: 26
  },
  cartRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingVertical: 14,
    gap: 12
  },
  thumb: {
    width: 60,
    height: 60,
    borderRadius: 12,
    borderCurve: 'continuous',
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center'
  },
  itemCopy: {
    flex: 1,
    gap: 3
  },
  itemName: {
    fontWeight: '600'
  },
  itemControls: {
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8
  },
  qtyPill: {
    height: 32,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center'
  },
  qtyBtn: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center'
  },
  qtyNum: {
    minWidth: 24,
    textAlign: 'center',
    fontWeight: '600'
  },
  itemTotal: {
    fontWeight: '600'
  },
  removeBtn: {
    paddingTop: 2
  },
  inputRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12
  },
  inputLabel: {
    width: 64
  },
  inputField: {
    flex: 1,
    paddingVertical: 12
  },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: Spacing.xl,
    paddingTop: 14,
    gap: 10
  },
  totalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  errorBanner: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: Radii.chip,
    borderCurve: 'continuous'
  },
  primaryBtn: {
    height: 48,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20
  },
  secondaryBtn: {
    height: 38,
    alignItems: 'center',
    justifyContent: 'center'
  },
  emptyWrap: {
    flex: 1,
    justifyContent: 'center'
  },
  emptyActions: {
    marginTop: 10,
    gap: 6,
    alignItems: 'center'
  },
  confirmHero: {
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6
  }
});
