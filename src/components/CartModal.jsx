import React, { useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BranchPickerModal } from '@/components/BranchPickerModal';
import { PickupSchedulePicker } from '@/components/PickupSchedulePicker';
import { ProductVisual } from '@/components/ProductVisual';
import { ReservationReceiptCard } from '@/components/ReservationReceiptCard';
import { Radii, Spacing } from '@/constants/theme';
import { formatPrice, getBranchById, getCatalogForBranch } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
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
    router.push('/(tabs)/products');
  }
  function viewReservations() {
    closeCart();
    router.push('/(tabs)/reservations');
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
      if (Platform.OS !== 'web') {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
      setConfirmation(reservation);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Your reservation could not be confirmed. Please try again.');
    }
  }
  return <Modal visible={open} animationType="slide" presentationStyle="pageSheet" onRequestClose={closeCart}>
      <KeyboardAvoidingView style={[styles.shell, {
      backgroundColor: colors.background,
      paddingTop: Platform.OS === 'ios' ? 8 : insets.top
    }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {/* Header */}
        <View style={[styles.header, {
        borderBottomColor: colors.line
      }]}>
          <View>
            <Text style={[styles.headerKicker, {
            color: colors.muted
          }]}>
              Branch pickup
            </Text>
            <Text style={[styles.headerTitle, {
            color: colors.ink
          }]}>
              Reservation cart
            </Text>
          </View>
          <Pressable onPress={closeCart} accessibilityLabel="Close cart" style={[styles.closeBtn, {
          backgroundColor: colors.surface
        }]}>
            <Ionicons name="close" size={21} color={colors.ink} />
          </Pressable>
        </View>

        {confirmation ? <>
            <ScrollView contentContainerStyle={styles.bodyContent} showsVerticalScrollIndicator={false}>
              <View style={styles.confirmHeader}>
                <Ionicons name="checkmark-circle" size={44} color={colors.success} />
                <Text style={[styles.confirmTitle, {
              color: colors.ink
            }]}>
                  Your items are reserved
                </Text>
                <Text style={[styles.confirmDesc, {
              color: colors.muted
            }]}>
                  Show this reference at your branch before the deadline. Pay at
                  pickup; final prices are checked at the cashier.
                </Text>
              </View>

              <ReservationReceiptCard reservation={confirmation} />

              <Text style={[styles.confirmFooterNote, {
            color: colors.muted
          }]}>
                Stock is held on this device until two hours after your scheduled
                pickup time.
              </Text>
            </ScrollView>

            <View style={[styles.footer, {
          borderTopColor: colors.line,
          paddingBottom: Math.max(insets.bottom, 18)
        }]}>
              <Pressable onPress={viewReservations} style={[styles.primaryBtn, {
            backgroundColor: colors.accent
          }]}>
                <Text style={[styles.primaryBtnText, {
              color: colors.onAccent
            }]}>
                  Your reservations
                </Text>
              </Pressable>
              <Pressable onPress={continueShopping} style={styles.secondaryBtn}>
                <Text style={[styles.secondaryBtnText, {
              color: colors.muted
            }]}>
                  Continue shopping
                </Text>
              </Pressable>
            </View>
          </> : items.length > 0 ? <>
            <ScrollView contentContainerStyle={styles.bodyContent} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              {/* Pickup Branch */}
              <View style={[styles.pickupCard, {
            backgroundColor: colors.surface
          }]}>
                <View style={styles.sectionHeadingRow}>
                  <Ionicons name="location-outline" size={18} color={colors.accent} />
                  <Text style={[styles.sectionTitle, {
                color: colors.ink
              }]}>
                    Pickup branch
                  </Text>
                </View>

                <Pressable onPress={() => setBranchPickerOpen(true)} style={[styles.selectBox, {
              backgroundColor: colors.background,
              borderColor: colors.line
            }]}>
                  <Text style={[styles.selectText, {
                color: colors.ink
              }]}>
                    {selectedBranch ? `${selectedBranch.name} (${selectedBranch.code})` : 'Choose a branch'}
                  </Text>
                  <Ionicons name="chevron-down" size={18} color={colors.muted} />
                </Pressable>

                {selectedBranch ? <View style={{
              gap: 2
            }}>
                    <Text style={[styles.branchInfo, {
                color: colors.muted
              }]}>
                      {selectedBranch.address}
                    </Text>
                    <Text style={[styles.branchInfo, {
                color: colors.muted
              }]}>
                      {selectedBranch.phone}
                    </Text>
                  </View> : null}
                <Text style={[styles.smallHint, {
              color: colors.muted
            }]}>
                  Available stock is held at your chosen branch once you reserve.
                </Text>
              </View>

              {/* Pickup Schedule */}
              <PickupSchedulePicker date={pickupDate} time={pickupTime} now={now} onChange={(d, t) => {
            setPickupSchedule(d, t);
            setError('');
          }} />

              {/* Cart Items */}
              <View style={styles.itemsSection}>
                <View style={styles.itemsHeader}>
                  <Text style={[styles.sectionTitle, {
                color: colors.ink
              }]}>
                    Your items{' '}
                    <Text style={{
                  color: colors.muted,
                  fontWeight: '400'
                }}>
                      ({items.length})
                    </Text>
                  </Text>
                  <Pressable onPress={clear} hitSlop={8}>
                    <Text style={[styles.clearText, {
                  color: colors.muted
                }]}>
                      Clear cart
                    </Text>
                  </Pressable>
                </View>

                {lines.map(item => <View key={item.productId} style={[styles.cartItem, {
              borderBottomColor: colors.line
            }]}>
                    <View style={[styles.thumb, {
                backgroundColor: colors.surface
              }]}>
                      {item.product ? <ProductVisual product={item.product} size={32} /> : <Ionicons name="cube-outline" size={24} color={colors.muted} />}
                    </View>

                    <View style={styles.itemCopy}>
                      <Text style={[styles.itemTitle, {
                  color: colors.ink
                }]} numberOfLines={2}>
                        {item.product?.name || item.name}
                      </Text>
                      <Text style={[styles.itemUnit, {
                  color: colors.muted
                }]}>
                        {formatPrice(item.unitPrice)} /{' '}
                        {item.product?.unit || item.unit || 'unit'}
                      </Text>
                      <Text style={[styles.itemSubtotal, {
                  color: colors.ink
                }]}>
                        {formatPrice(item.total)}
                      </Text>

                      {item.available !== null && <Text style={[styles.itemStock, {
                  color: item.issue ? colors.danger : colors.success
                }]}>
                          {!item.product ? 'No longer available' : item.available === 0 ? 'Out of stock at this branch' : item.issue ? `Only ${item.available} available. Reduce quantity.` : `${item.available} available at this branch`}
                        </Text>}

                      <View style={[styles.qtyPill, {
                  borderColor: colors.line
                }]}>
                        <Pressable onPress={() => changeQuantity(item.productId, item.quantity - 1)} accessibilityLabel={`Decrease quantity of ${item.name}`} style={styles.qtyPillBtn}>
                          <Ionicons name="remove" size={16} color={colors.ink} />
                        </Pressable>
                        <Text style={[styles.qtyNum, {
                    color: colors.ink
                  }]}>
                          {item.quantity}
                        </Text>
                        <Pressable disabled={item.quantity >= 9999 || item.available !== null && item.quantity >= item.available} onPress={() => changeQuantity(item.productId, item.quantity + 1)} accessibilityLabel={`Increase quantity of ${item.name}`} style={styles.qtyPillBtn}>
                          <Ionicons name="add" size={16} color={item.available !== null && item.quantity >= item.available ? colors.muted : colors.ink} />
                        </Pressable>
                      </View>
                    </View>

                    <Pressable onPress={() => changeQuantity(item.productId, 0)} accessibilityLabel={`Remove ${item.name}`} style={styles.removeBtn}>
                      <Ionicons name="trash-outline" size={19} color={colors.muted} />
                    </Pressable>
                  </View>)}
              </View>

              {/* Pickup Contact Details (No login needed!) */}
              <View style={styles.contactSection}>
                <Text style={[styles.sectionTitle, {
              color: colors.ink
            }]}>
                  Pickup details
                </Text>

                <View style={styles.fieldGroup}>
                  <Text style={[styles.fieldLabel, {
                color: colors.ink
              }]}>
                    Pickup name
                  </Text>
                  <TextInput style={[styles.input, {
                backgroundColor: colors.surface,
                borderColor: colors.line,
                color: colors.ink
              }]} placeholder="Full name for branch pickup" placeholderTextColor={colors.muted} value={pickupName} onChangeText={value => {
                setPickupName(value);
                setError('');
              }} maxLength={100} />
                </View>

                <View style={styles.fieldGroup}>
                  <Text style={[styles.fieldLabel, {
                color: colors.ink
              }]}>
                    Contact number{' '}
                    <Text style={{
                  color: colors.muted,
                  fontWeight: '400'
                }}>
                      (optional)
                    </Text>
                  </Text>
                  <TextInput style={[styles.input, {
                backgroundColor: colors.surface,
                borderColor: colors.line,
                color: colors.ink
              }]} placeholder="09XX XXX XXXX" placeholderTextColor={colors.muted} keyboardType="phone-pad" value={phone} onChangeText={setPhone} maxLength={30} />
                </View>
                <Text style={[styles.smallHint, {
              color: colors.muted
            }]}>
                  Reservations are saved locally on this device — no sign-in required.
                </Text>
              </View>
            </ScrollView>

            {/* Footer CTA */}
            <View style={[styles.footer, {
          borderTopColor: colors.line,
          backgroundColor: colors.background,
          paddingBottom: Math.max(insets.bottom, 16)
        }]}>
              <View style={styles.totalRow}>
                <Text style={[styles.totalLabel, {
              color: colors.muted
            }]}>
                  Estimated total
                </Text>
                <Text style={[styles.totalValue, {
              color: colors.ink
            }]}>
                  {formatPrice(total)}
                </Text>
              </View>
              <Text style={[styles.footerNote, {
            color: colors.muted
          }]}>
                Pay at pickup. Final prices are checked at the cashier.
              </Text>

              {Boolean(error) && <View style={[styles.errorBanner, {
            backgroundColor: colors.dangerSoft
          }]}>
                  <Text style={[styles.errorText, {
              color: colors.danger
            }]}>
                    {error}
                  </Text>
                </View>}

              <Pressable disabled={!canReserve} onPress={handleReserve} style={[styles.primaryBtn, {
            backgroundColor: colors.accent,
            opacity: canReserve ? 1 : 0.45
          }]}>
                <Text style={[styles.primaryBtnText, {
              color: colors.onAccent
            }]}>
                  {!selectedBranch ? 'Choose a pickup branch' : lines.some(l => l.issue) ? 'Check branch stock' : scheduleError ? 'Choose pickup date & time' : !pickupName.trim() ? 'Enter pickup name' : 'Reserve at this branch'}
                </Text>
              </Pressable>

              <Pressable onPress={continueShopping} style={styles.secondaryBtn}>
                <Text style={[styles.secondaryBtnText, {
              color: colors.muted
            }]}>
                  Continue shopping
                </Text>
              </Pressable>
            </View>
          </> : <View style={styles.emptyState}>
            <Ionicons name="cart-outline" size={44} color={colors.muted} />
            <Text style={[styles.emptyTitle, {
          color: colors.ink
        }]}>
              Your cart is empty
            </Text>
            <Text style={[styles.emptyDesc, {
          color: colors.muted
        }]}>
              Browse products and add the supplies you need.
            </Text>
            <Pressable onPress={continueShopping} style={[styles.primaryBtn, {
          backgroundColor: colors.accent,
          width: '100%'
        }]}>
              <Text style={[styles.primaryBtnText, {
            color: colors.onAccent
          }]}>
                Continue shopping
              </Text>
            </Pressable>
            <Pressable onPress={viewReservations} style={styles.secondaryBtn}>
              <Text style={[styles.secondaryBtnText, {
            color: colors.muted
          }]}>
                Your reservations
              </Text>
            </Pressable>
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
  header: {
    paddingHorizontal: Spacing.xl,
    paddingVertical: Spacing.lg,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  headerKicker: {
    fontSize: 12,
    marginBottom: 2
  },
  headerTitle: {
    fontSize: 23,
    fontWeight: '700',
    letterSpacing: -0.5
  },
  closeBtn: {
    width: 40,
    height: 40,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  bodyContent: {
    padding: Spacing.xl,
    gap: 22,
    paddingBottom: 32
  },
  pickupCard: {
    padding: Spacing.lg,
    borderRadius: Radii.field,
    gap: 10
  },
  sectionHeadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '600'
  },
  selectBox: {
    minHeight: 46,
    borderRadius: Radii.field,
    borderWidth: 1,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8
  },
  selectText: {
    fontSize: 14,
    fontWeight: '500',
    flex: 1
  },
  branchInfo: {
    fontSize: 12,
    lineHeight: 18
  },
  smallHint: {
    fontSize: 12,
    lineHeight: 17
  },
  itemsSection: {
    gap: 8
  },
  itemsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  clearText: {
    fontSize: 13,
    fontWeight: '500'
  },
  cartItem: {
    paddingVertical: 14,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12
  },
  thumb: {
    width: 66,
    height: 66,
    borderRadius: Radii.field,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center'
  },
  itemCopy: {
    flex: 1,
    gap: 3
  },
  itemTitle: {
    fontSize: 14,
    fontWeight: '600',
    lineHeight: 19
  },
  itemUnit: {
    fontSize: 12
  },
  itemSubtotal: {
    fontSize: 15,
    fontWeight: '700',
    marginTop: 2
  },
  itemStock: {
    fontSize: 12,
    fontWeight: '500',
    marginTop: 2
  },
  qtyPill: {
    alignSelf: 'flex-start',
    marginTop: 8,
    height: 36,
    borderRadius: Radii.pill,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center'
  },
  qtyPillBtn: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center'
  },
  qtyNum: {
    minWidth: 28,
    textAlign: 'center',
    fontSize: 14,
    fontWeight: '600'
  },
  removeBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center'
  },
  contactSection: {
    gap: 12
  },
  fieldGroup: {
    gap: 6
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600'
  },
  input: {
    minHeight: 46,
    borderRadius: Radii.field,
    borderWidth: 1,
    paddingHorizontal: 14,
    fontSize: 15
  },
  footer: {
    borderTopWidth: 1,
    paddingHorizontal: Spacing.xl,
    paddingTop: Spacing.lg,
    gap: 8
  },
  totalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  totalLabel: {
    fontSize: 14
  },
  totalValue: {
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.5
  },
  footerNote: {
    fontSize: 11
  },
  errorBanner: {
    padding: 12,
    borderRadius: Radii.field,
    marginTop: 4
  },
  errorText: {
    fontSize: 12,
    fontWeight: '500'
  },
  primaryBtn: {
    minHeight: 50,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 6,
    paddingHorizontal: 20
  },
  primaryBtnText: {
    fontSize: 15,
    fontWeight: '600'
  },
  secondaryBtn: {
    minHeight: 42,
    alignItems: 'center',
    justifyContent: 'center'
  },
  secondaryBtnText: {
    fontSize: 14,
    fontWeight: '500'
  },
  emptyState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.xxl,
    gap: 12
  },
  emptyTitle: {
    fontSize: 22,
    fontWeight: '700'
  },
  emptyDesc: {
    fontSize: 14,
    textAlign: 'center',
    marginBottom: 12
  },
  confirmHeader: {
    gap: 8
  },
  confirmTitle: {
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: -0.5
  },
  confirmDesc: {
    fontSize: 13,
    lineHeight: 20
  },
  confirmFooterNote: {
    fontSize: 12,
    lineHeight: 18
  }
});
