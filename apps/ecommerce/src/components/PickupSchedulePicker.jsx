import React, { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Radii, Type } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { formatPhilippineDateLabel, formatTime12h, getUpcomingPhilippineDates, pickupError } from '@/lib/pickupSchedule';

const TIME_SLOTS = ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00'];

export function PickupSchedulePicker({
  date,
  time,
  now,
  onChange
}) {
  const {
    colors
  } = useShopTheme();
  const upcomingDates = useMemo(() => getUpcomingPhilippineDates(now), [now]);
  // A day whose last time has passed cannot be chosen; a time picked first goes on the first day that still has it.
  const canPick = (day, slot) => !pickupError(day, slot, now);
  const error = date && time ? pickupError(date, time, now) : '';

  const choice = (key, label, chosen, disabled, onPress, style) => <Pressable
      key={key}
      disabled={disabled}
      onPress={() => {
        haptics.select();
        onPress();
      }}
      accessibilityRole="radio"
      accessibilityState={{ checked: chosen, disabled }}
      style={({ pressed }) => [styles.choice, style, { backgroundColor: chosen ? colors.ink : colors.fill, opacity: disabled ? 0.4 : pressed ? 0.7 : 1 }]}
    >
      <Text style={[Type.subhead, Type.medium, { color: chosen ? colors.background : colors.ink }]} numberOfLines={1}>{label}</Text>
    </Pressable>;

  return <View style={styles.container}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.bleed} contentContainerStyle={styles.days}>
        {upcomingDates.map(d => choice(d, formatPhilippineDateLabel(d, now).split(' · ')[0], date === d, !TIME_SLOTS.some(slot => canPick(d, slot)), () => onChange(d, time && !canPick(d, time) ? '' : time), styles.day))}
      </ScrollView>
      <View style={styles.times}>
        {TIME_SLOTS.map(slot => choice(slot, formatTime12h(slot), time === slot, Boolean(date) && !canPick(date, slot), () => onChange(date || upcomingDates.find(d => canPick(d, slot)) || '', slot), styles.time))}
      </View>
      <Text style={[Type.footnote, { color: error ? colors.danger : colors.muted }]}>{error || 'We hold it until two hours after this time'}</Text>
    </View>;
}

const styles = StyleSheet.create({
  container: { padding: 16, gap: 12 },
  bleed: { marginHorizontal: -16 },
  days: { paddingHorizontal: 16, gap: 8 },
  choice: { height: 44, borderRadius: Radii.cardSm, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center' },
  day: { paddingHorizontal: 16 },
  times: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  time: { flexGrow: 1, flexBasis: '30%' }
});
