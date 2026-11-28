import React, { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Radii, Spacing } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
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
      <View style={styles.headingRow}>
        <Ionicons name="calendar-outline" size={18} color={colors.accent} />
        <Text style={[styles.heading, {
        color: colors.ink
      }]}>
          Pickup date &amp; time
        </Text>
      </View>

      <Text style={[styles.fieldLabel, {
      color: colors.muted
    }]}>
        Pickup date
      </Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
        {upcomingDates.map(d => {
        const selected = date === d;
        return <Pressable key={d} onPress={() => onChange(d, time)} style={[styles.chip, {
          backgroundColor: selected ? colors.ink : colors.surface,
          borderColor: selected ? colors.ink : colors.line
        }]}>
              <Text style={[styles.chipText, {
            color: selected ? colors.background : colors.ink
          }]}>
                {formatPhilippineDateLabel(d, now)}
              </Text>
            </Pressable>;
      })}
      </ScrollView>

      <Text style={[styles.fieldLabel, {
      color: colors.muted,
      marginTop: 8
    }]}>
        Pickup time (store hours)
      </Text>
      <View style={styles.timeGrid}>
        {TIME_SLOTS.map(slot => {
        const disabled = Boolean(date && pickupError(date, slot, now));
        const selected = time === slot;
        return <Pressable key={slot} disabled={disabled} onPress={() => onChange(date || upcomingDates[0], slot)} style={[styles.timeChip, {
          backgroundColor: selected ? colors.accent : disabled ? colors.surface : colors.background,
          borderColor: selected ? colors.accent : disabled ? 'transparent' : colors.line,
          opacity: disabled ? 0.45 : 1
        }]}>
              <Text style={[styles.timeChipText, {
            color: selected ? colors.onAccent : disabled ? colors.muted : colors.ink
          }]}>
                {formatTime12h(slot)}
              </Text>
            </Pressable>;
      })}
      </View>

      <Text style={[styles.hint, {
      color: colors.muted
    }]}>
        Philippine time (UTC+8). Choose a time within the next seven days. Your hold
        expires two hours after pickup time.
      </Text>

      {Boolean(error) && <View style={[styles.errorBox, {
      backgroundColor: colors.dangerSoft
    }]}>
          <Text style={[styles.errorText, {
        color: colors.danger
      }]}>{error}</Text>
        </View>}
    </View>;
}

const styles = StyleSheet.create({
  container: {
    gap: 8
  },
  headingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 2
  },
  heading: {
    fontSize: 15,
    fontWeight: '600'
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '500'
  },
  chipsRow: {
    gap: 8,
    paddingVertical: 2
  },
  chip: {
    minHeight: 38,
    paddingHorizontal: 14,
    borderRadius: Radii.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center'
  },
  chipText: {
    fontSize: 13,
    fontWeight: '600'
  },
  timeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8
  },
  timeChip: {
    width: '31%',
    minHeight: 38,
    borderRadius: Radii.chip,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center'
  },
  timeChipText: {
    fontSize: 12,
    fontWeight: '600'
  },
  hint: {
    fontSize: 12,
    lineHeight: 17,
    marginTop: 2
  },
  errorBox: {
    padding: Spacing.md,
    borderRadius: Radii.field
  },
  errorText: {
    fontSize: 12,
    fontWeight: '500'
  }
});
