import React from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Icon } from '@/components/ui/Icon';
import { PressableScale } from '@/components/ui/PressableScale';
import { Radii, Type } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';

const HINT = 'Search tools, paint, tiles';

/** The search field. With `onPress` it is a button that leads to the search on Products. */
export function SearchField({ ref, value = '', onChange, onPress, hint = HINT, style }) {
  const { colors } = useShopTheme();
  const look = [styles.field, { backgroundColor: colors.fill }, style];
  const glass = <Icon sf="magnifyingglass" ion="search" size={20} strokeWidth={1.7} color={colors.muted} />;
  if (onPress) {
    return <PressableScale onPress={onPress} scaleTo={0.99} accessibilityRole="search" accessibilityLabel={HINT} style={look}>
        {glass}
        <Text style={[Type.body, styles.text, { color: colors.muted }]} numberOfLines={1}>{hint}</Text>
      </PressableScale>;
  }
  return <View style={look}>
      {glass}
      <TextInput ref={ref} value={value} onChangeText={onChange} placeholder={HINT} placeholderTextColor={colors.muted} accessibilityLabel={HINT} autoCorrect={false} style={[Type.body, styles.text, styles.input, { color: colors.ink }]} />
      {value ? <Pressable onPress={() => onChange('')} hitSlop={12} accessibilityRole="button" accessibilityLabel="Clear search">
          <Icon sf="xmark.circle.fill" ion="close-circle" size={18} color={colors.muted} />
        </Pressable> : null}
    </View>;
}

const styles = StyleSheet.create({
  field: { height: 52, paddingHorizontal: 16, borderRadius: Radii.field, borderCurve: 'continuous', flexDirection: 'row', alignItems: 'center', gap: 10 },
  text: { flex: 1 },
  input: { height: '100%', outlineStyle: 'none' }
});
