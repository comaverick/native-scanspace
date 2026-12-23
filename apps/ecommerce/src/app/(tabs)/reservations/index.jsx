import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, Stack } from 'expo-router';
import { HeaderActions } from '@/components/HeaderActions';
import { ReservationReceiptCard } from '@/components/ReservationReceiptCard';
import { EmptyState } from '@/components/ui/Grouped';
import { Icon } from '@/components/ui/Icon';
import { PressableScale } from '@/components/ui/PressableScale';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Fonts, Radii, Spacing, Type } from '@/constants/theme';
import { usePage } from '@/hooks/use-page';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { isReservationHeld, useReservationsStore } from '@/store/reservationsStore';

export default function ReservationsScreen() {
  const {
    colors
  } = useShopTheme();
  const { page } = usePage(672);
  const records = useReservationsStore(s => s.records);
  const cancelReservation = useReservationsStore(s => s.cancelReservation);

  const [segment, setSegment] = useState(0);
  const [message, setMessage] = useState('');
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => setTick(v => v + 1), 30000);
    return () => clearInterval(timer);
  }, []);

  const {
    activeRecords,
    pastRecords
  } = useMemo(() => {
    void tick;
    const active = [];
    const past = [];
    for (const record of records) {
      if (isReservationHeld(record)) {
        active.push(record);
      } else {
        past.push(record);
      }
    }
    return {
      activeRecords: active,
      pastRecords: past
    };
  }, [records, tick]);

  const visibleRecords = segment === 0 ? activeRecords : pastRecords;

  async function performCancel(id) {
    let updated;
    try {
      updated = await cancelReservation(id);
    } catch (err) {
      setMessage(err.message);
      return;
    }
    if (updated?.status === 'CANCELLED') {
      haptics.warning();
      setMessage('Reservation cancelled and stock released.');
    } else {
      setMessage('This reservation is no longer active.');
    }
  }

  function promptCancel(record) {
    haptics.tap();
    setMessage('');
    if (Platform.OS === 'web') {
      performCancel(record.id);
      return;
    }
    Alert.alert('Cancel Reservation?', `Release all reserved items for ${record.reservationNumber}?`, [{
      text: 'Keep Hold',
      style: 'cancel'
    }, {
      text: 'Cancel Reservation',
      style: 'destructive',
      onPress: () => performCancel(record.id)
    }]);
  }

  return <>
      {Platform.OS !== 'web' ? <Stack.Title large>Pickups</Stack.Title> : null}
      <HeaderActions title="Pickups" />

      <ScrollView style={[styles.screen, {
      backgroundColor: colors.background
    }]} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={[styles.content, page]} showsVerticalScrollIndicator={false}>
        <SegmentedControl segments={[activeRecords.length > 0 ? `Active (${activeRecords.length})` : 'Active', pastRecords.length > 0 ? `History (${pastRecords.length})` : 'History']} selectedIndex={segment} onChange={setSegment} />

        {Boolean(message) && <View style={[styles.feedbackBanner, {
        backgroundColor: colors.successSoft
      }]}>
            <Text style={[Type.footnote, styles.feedbackText, {
          color: colors.success
        }]}>{message}</Text>
            <Pressable onPress={() => setMessage('')} hitSlop={8}>
              <Icon sf="xmark.circle.fill" ion="close-circle" size={16} color={colors.success} />
            </Pressable>
          </View>}

        {visibleRecords.length > 0 ? <View style={styles.list}>
            {visibleRecords.map(record => {
          const held = isReservationHeld(record);
          return <ReservationReceiptCard key={record.id} reservation={record}>
                  {held ? <Pressable onPress={() => promptCancel(record)} style={({
              pressed
            }) => [styles.cancelBtn, {
              borderTopColor: colors.line,
              opacity: pressed ? 0.55 : 1
            }]}>
                      <Text style={[Type.subhead, styles.cancelBtnText, {
                color: colors.danger
              }]}>
                        Cancel Reservation
                      </Text>
                    </Pressable> : null}
                </ReservationReceiptCard>;
        })}
          </View> : <EmptyState sf={segment === 0 ? 'bag' : 'clock'} icon={segment === 0 ? 'bag-handle-outline' : 'time-outline'} title={segment === 0 ? 'No active pickups' : 'No past reservations'} message={segment === 0 ? 'Reserve tools and supplies from your bag to hold branch stock.' : 'Cancelled and expired reservation receipts appear here.'} action={segment === 0 ? <PressableScale haptic onPress={() => router.push('/products')} style={[styles.primaryBtn, {
        backgroundColor: colors.accent
      }]}>
                <Text style={[Type.subhead, styles.primaryBtnText, {
          color: colors.onAccent
        }]}>Browse Products</Text>
              </PressableScale> : null} />}

        <Text style={[Type.footnote, styles.policyText, {
        color: colors.tertiary
      }]}>
          Holds expire two hours after your scheduled pickup time. Show your pickup reference at the branch counter to collect and pay.
        </Text>
      </ScrollView>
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
    gap: Spacing.lg
  },
  feedbackBanner: {
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.md,
    borderRadius: Radii.field,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm
  },
  feedbackText: {
    fontFamily: Fonts.sansMedium,
    fontWeight: '500',
    flex: 1
  },
  list: {
    gap: Spacing.lg
  },
  cancelBtn: {
    marginTop: Spacing.xs,
    paddingTop: Spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    alignItems: 'center'
  },
  cancelBtnText: {
    fontFamily: Fonts.sansSemi,
    fontWeight: '600'
  },
  primaryBtn: {
    marginTop: Spacing.sm,
    height: 44,
    paddingHorizontal: Spacing.xl,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  primaryBtnText: {
    fontFamily: Fonts.sansSemi,
    fontWeight: '600'
  },
  policyText: {
    paddingHorizontal: Spacing.xs
  }
});
