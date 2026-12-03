import React, { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Radii, Spacing, Type } from '@/constants/theme';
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
  const error = date && time ? pickupError(date, time, now) : '';

  return <View style={styles.container}>
      <Text style={[Type.caption, styles.fieldLabel, {
      color: colors.muted
    }]}>Date</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
        {upcomingDates.map(d => {
        const selected = date === d;
        return <Pressable key={d} onPress={() => {
          haptics.select();
          onChange(d, time);
        }} style={[styles.chip, {
          backgroundColor: selected ? colors.ink : colors.surface
        }]}>
              <Text style={[Type.footnote, styles.chipText, {
            color: selected ? colors.background : colors.ink
          }]}>
                {formatPhilippineDateLabel(d, now)}
              </Text>
            </Pressable>;
      })}
      </ScrollView>

      <Text style={[Type.caption, styles.fieldLabel, {
      color: colors.muted,
      marginTop: 6
    }]}>
        Time (store hours · PH time)
      </Text>
      <View style={styles.timeGrid}>
        {TIME_SLOTS.map(slot => {
        const disabled = Boolean(date && pickupError(date, slot, now));
        const selected = time === slot;
        return <Pressable key={slot} disabled={disabled} onPress={() => {
          haptics.select();
          onChange(date || upcomingDates[0], slot);
        }} style={[styles.timeChip, {
          backgroundColor: selected ? colors.accent : colors.surface,
          opacity: disabled ? 0.35 : 1
        }]}>
              <Text style={[Type.caption, styles.timeChipText, {
            color: selected ? colors.onAccent : colors.ink
          }]}>
                {formatTime12h(slot)}
              </Text>
            </Pressable>;
      })}
      </View>

      {Boolean(error) && <View style={[styles.errorBox, {
      backgroundColor: colors.dangerSoft
    }]}>
          <Text style={[Type.footnote, {
        color: colors.danger,
        fontWeight: '500'
      }]}>{error}</Text>
        </View>}
    </View>;
}

const styles = StyleSheet.create({
  container: {
    paddingVertical: Spacing.md,
    gap: 10
  },
  fieldLabel: {
    fontWeight: '500'
  },
  chipsRow: {
    gap: 8
  },
  chip: {
    height: 35,
    paddingHorizontal: 14,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  chipText: {
    fontWeight: '600'
  },
  timeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8
  },
  timeChip: {
    width: '31.2%',
    height: 36,
    borderRadius: Radii.chip,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center'
  },
  timeChipText: {
    fontWeight: '600'
  },
  errorBox: {
    padding: Spacing.md,
    borderRadius: Radii.chip,
    borderCurve: 'continuous'
  }
});
