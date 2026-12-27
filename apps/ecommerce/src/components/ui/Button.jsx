import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { Icon } from '@/components/ui/Icon';
import { PressableScale } from '@/components/ui/PressableScale';
import { Type } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';

/** The shop's one filled button. `quiet` is for the second choice beside it; `done` is the green answer after a press; `danger` throws something away. */
export function Button({ title, onPress, sf, icon, disabled = false, quiet = false, done = false, danger = false, small = false, style }) {
  const { colors, isDark } = useShopTheme();
  const back = disabled || quiet ? colors.fill : done ? colors.success : danger ? colors.danger : colors.accent;
  const ink = disabled ? colors.muted : quiet ? colors.ink : (done || danger) && isDark ? colors.background : colors.onAccent;
  return <PressableScale haptic disabled={disabled} onPress={onPress} accessibilityRole="button" accessibilityLabel={title} style={[styles.button, small && styles.small, { backgroundColor: back }, style]}>
      {sf ? <Icon sf={sf} ion={icon} size={18} strokeWidth={1.8} color={ink} /> : null}
      <Text style={[small ? styles.smallText : Type.headline, { color: ink }]} numberOfLines={1}>{title}</Text>
    </PressableScale>;
}

const styles = StyleSheet.create({
  button: { height: 52, borderRadius: 26, borderCurve: 'continuous', paddingHorizontal: 24, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  small: { height: 44, borderRadius: 22, paddingHorizontal: 20 },
  smallText: { ...Type.subhead, fontWeight: '600' }
});
