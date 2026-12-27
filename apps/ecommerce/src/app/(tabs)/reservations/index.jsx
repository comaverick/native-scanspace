import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, Stack } from 'expo-router';
import { HeaderActions } from '@/components/HeaderActions';
import { PageTitle } from '@/components/PageTitle';
import { ReservationReceiptCard } from '@/components/ReservationReceiptCard';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/Grouped';
import { Icon } from '@/components/ui/Icon';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Radii, Type } from '@/constants/theme';
import { usePage } from '@/hooks/use-page';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { isReservationHeld, useReservationsStore } from '@/store/reservationsStore';

export default function ReservationsScreen() {
  const {
    colors
  } = useShopTheme();
  const { wide, page } = usePage();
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
      setMessage('Cancelled. The branch can sell these again.');
    } else {
      setMessage('This reservation had already ended.');
    }
  }

  function promptCancel(record) {
    haptics.tap();
    setMessage('');
    if (Platform.OS === 'web') {
      performCancel(record.id);
      return;
    }
    Alert.alert('Cancel this reservation?', `${record.reservationNumber} is no longer held for you.`, [{
      text: 'Keep it',
      style: 'cancel'
    }, {
      text: 'Cancel reservation',
      style: 'destructive',
      onPress: () => performCancel(record.id)
    }]);
  }

  return <>
      {Platform.OS !== 'web' ? <Stack.Title large>Pickups</Stack.Title> : null}
      <HeaderActions title="Pickups" />

      <ScrollView style={{ backgroundColor: colors.background }} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={[styles.content, page]} showsVerticalScrollIndicator={false}>
        <PageTitle>Pickups</PageTitle>
        <SegmentedControl segments={[activeRecords.length > 0 ? `Waiting (${activeRecords.length})` : 'Waiting', pastRecords.length > 0 ? `Earlier (${pastRecords.length})` : 'Earlier']} selectedIndex={segment} onChange={setSegment} style={wide && styles.switch} />

        {message ? <View style={[styles.message, { backgroundColor: colors.surface }]}>
            <Text accessibilityRole="alert" style={[Type.subhead, styles.grow, { color: colors.ink }]}>{message}</Text>
            <Pressable onPress={() => setMessage('')} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close">
              <Icon sf="xmark" ion="close" size={18} color={colors.muted} />
            </Pressable>
          </View> : null}

        {visibleRecords.length > 0 ? <View style={[styles.list, wide && styles.listWide]}>
            {visibleRecords.map(record => <ReservationReceiptCard key={record.id} reservation={record} style={wide && styles.receiptWide}>
                {isReservationHeld(record) ? <Pressable onPress={() => promptCancel(record)} accessibilityRole="button" style={({ pressed }) => [styles.cancel, { opacity: pressed ? 0.55 : 1 }]}>
                    <Text style={[Type.subhead, Type.medium, { color: colors.danger }]}>Cancel reservation</Text>
                  </Pressable> : null}
              </ReservationReceiptCard>)}
          </View> : <EmptyState
              sf={segment === 0 ? 'shippingbox' : 'clock'}
              icon={segment === 0 ? 'cube-outline' : 'time-outline'}
              title={segment === 0 ? 'Nothing to pick up' : 'No earlier pickups'}
              message={segment === 0 ? 'What you reserve waits here with its pickup number' : 'Receipts you picked up, cancelled or let expire'}
              action={segment === 0 ? <Button title="Browse products" small onPress={() => router.push('/products')} style={styles.browse} /> : null}
            />}

        {visibleRecords.length > 0 && segment === 0 ? <Text style={[Type.footnote, { color: colors.muted }]}>Show the receipt at the counter and pay there. We hold it until two hours after your pickup time.</Text> : null}
      </ScrollView>
    </>;
}

const styles = StyleSheet.create({
  content: { paddingTop: 8, paddingBottom: 48, gap: 20 },
  switch: { width: 360 },
  message: { minHeight: 52, paddingHorizontal: 16, paddingVertical: 12, borderRadius: Radii.cardSm, borderCurve: 'continuous', flexDirection: 'row', alignItems: 'center', gap: 12 },
  grow: { flex: 1 },
  list: { gap: 20 },
  listWide: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: 24 },
  receiptWide: { width: 520, maxWidth: '100%' },
  cancel: { minHeight: 44, marginTop: 8, marginBottom: -12, alignItems: 'center', justifyContent: 'center' },
  browse: { marginTop: 8 }
});
