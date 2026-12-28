import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Icon } from '@/components/ui/Icon';
import { Swap } from '@/components/ui/Moves';
import { Radii, Type } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';

/** How many: minus, the number, plus. With `removes`, minus at one takes the item away. */
export function Stepper({ value, onChange, max = Infinity, removes = false, disabled = false, name = '', height = 44 }) {
  const { colors } = useShopTheme();
  const least = removes ? 0 : 1;
  const step = (by, sf, ion, label, off) => <Pressable
      onPress={() => {
        haptics.select();
        onChange(value + by);
      }}
      disabled={off}
      hitSlop={{ top: (44 - height) / 2, bottom: (44 - height) / 2 }}
      accessibilityRole="button"
      accessibilityLabel={`${label}${name ? ` of ${name}` : ''}`}
      style={({ pressed }) => [styles.button, { height, opacity: pressed ? 0.5 : 1 }]}
    >
      <Icon sf={sf} ion={ion} size={16} strokeWidth={1.8} color={off ? colors.tertiary : colors.ink} />
    </Pressable>;
  const bin = removes && value === 1;
  return <View style={[styles.stepper, { height, backgroundColor: colors.fill }]}>
      {step(-1, bin ? 'trash' : 'minus', bin ? 'trash-outline' : 'remove', bin ? 'Remove one' : 'Decrease quantity', disabled || value <= least)}
      <Swap id={value}><Text style={[Type.subhead, styles.value, { color: colors.ink }]}>{value}</Text></Swap>
      {step(1, 'plus', 'add', 'Increase quantity', disabled || value >= max)}
    </View>;
}

const styles = StyleSheet.create({
  stepper: { flexDirection: 'row', alignItems: 'center', borderRadius: Radii.control, borderCurve: 'continuous' },
  button: { width: 44, alignItems: 'center', justifyContent: 'center' },
  value: { minWidth: 24, textAlign: 'center', fontWeight: '600' }
});
