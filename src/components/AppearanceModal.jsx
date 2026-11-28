import React from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Radii, Spacing } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { useStoreAppearance } from '@/store/appearanceStore';

const OPTIONS = [{
  value: 'system',
  label: 'Use system setting',
  icon: 'contrast-outline'
}, {
  value: 'light',
  label: 'Light',
  icon: 'sunny-outline'
}, {
  value: 'dark',
  label: 'Dark',
  icon: 'moon-outline'
}];

export function AppearanceModal({
  visible,
  onClose
}) {
  const {
    colors
  } = useShopTheme();
  const appearance = useStoreAppearance(s => s.appearance);
  const setAppearance = useStoreAppearance(s => s.setAppearance);
  return <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={[styles.backdrop, {
      backgroundColor: colors.overlay
    }]} onPress={onClose}>
        <Pressable style={[styles.card, {
        backgroundColor: colors.elevated,
        borderColor: colors.line
      }]} onPress={e => e.stopPropagation()}>
          <Text style={[styles.title, {
          color: colors.ink
        }]}>Appearance</Text>
          <View style={styles.list}>
            {OPTIONS.map(option => {
            const selected = appearance === option.value;
            return <Pressable key={option.value} accessibilityRole="button" accessibilityState={{
              selected
            }} onPress={() => {
              setAppearance(option.value);
              onClose();
            }} style={[styles.row, selected && {
              backgroundColor: colors.surface
            }]}>
                  <View style={styles.rowLeft}>
                    <Ionicons name={option.icon} size={20} color={selected ? colors.accent : colors.muted} />
                    <Text style={[styles.label, {
                  color: colors.ink,
                  fontWeight: selected ? '600' : '400'
                }]}>
                      {option.label}
                    </Text>
                  </View>
                  {selected && <Ionicons name="checkmark" size={20} color={colors.accent} />}
                </Pressable>;
          })}
          </View>
        </Pressable>
      </Pressable>
    </Modal>;
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: Spacing.xl
  },
  card: {
    width: '100%',
    maxWidth: 320,
    borderRadius: Radii.card,
    borderWidth: 1,
    padding: Spacing.lg
  },
  title: {
    fontSize: 17,
    fontWeight: '600',
    letterSpacing: -0.3,
    marginBottom: Spacing.md,
    paddingHorizontal: Spacing.xs
  },
  list: {
    gap: 4
  },
  row: {
    minHeight: 48,
    borderRadius: Radii.field,
    paddingHorizontal: Spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  rowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12
  },
  label: {
    fontSize: 15
  }
});
