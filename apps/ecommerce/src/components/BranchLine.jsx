import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { Icon } from '@/components/ui/Icon';
import { Type } from '@/constants/theme';
import { getBranchById } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';

/** "Pickup at Makati Main Branch": one quiet line that opens the choice of branch. */
export function BranchLine({ branchId, onPress, style }) {
  const { colors } = useShopTheme();
  const branch = getBranchById(branchId);
  return <Pressable
      onPress={() => {
        haptics.tap();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={branch ? `Pickup at ${branch.name}. Change` : 'Choose a pickup branch'}
      style={({ pressed }) => [styles.line, pressed && { opacity: 0.55 }, style]}
    >
      <Icon sf="mappin.and.ellipse" ion="location" size={16} strokeWidth={1.7} color={colors.muted} />
      <Text style={[styles.text, { color: colors.muted }]} numberOfLines={1}>
        {branch ? 'Pickup at ' : 'Showing '}
        <Text style={[Type.semi, { color: colors.ink }]}>{branch ? branch.name : 'all branches'}</Text>
      </Text>
      <Icon sf="chevron.down" ion="chevron-down" size={16} strokeWidth={1.7} color={colors.muted} />
    </Pressable>;
}

const styles = StyleSheet.create({
  line: { minHeight: 44, flexShrink: 1, alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 4 },
  text: { ...Type.subhead, flexShrink: 1 }
});
