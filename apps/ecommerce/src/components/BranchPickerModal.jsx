import React from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GroupedSection, ListRow } from '@/components/ui/Grouped';
import { Icon } from '@/components/ui/Icon';
import { Fonts, Radii, Spacing, Type } from '@/constants/theme';
import { STORE_BRANCHES } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';

export function BranchPickerModal({
  visible,
  selectedBranchId,
  allowEmpty = false,
  onSelect,
  onClose
}) {
  const insets = useSafeAreaInsets();
  const {
    colors
  } = useShopTheme();

  function pick(id) {
    haptics.select();
    onSelect(id);
    onClose();
  }

  return <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.shell, {
      backgroundColor: colors.background,
      paddingTop: Platform.OS === 'ios' ? 8 : insets.top
    }]}>
        {Platform.OS === 'ios' && <View style={[styles.grabber, {
        backgroundColor: colors.fillStrong
      }]} />}

        {/* Native iOS Sheet Header with Circular Dismiss Button */}
        <View style={styles.navBar}>
          <View style={styles.navSide} />
          <Text style={[Type.title3, {
          color: colors.ink
        }]}>Choose Branch</Text>
          <View style={[styles.navSide, styles.navRight]}>
            <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close" style={({
            pressed
          }) => [styles.closeCircle, {
            backgroundColor: colors.fill,
            opacity: pressed ? 0.65 : 1
          }]}>
              <Icon sf="xmark" ion="close" size={18} weight="semibold" color={colors.ink} />
            </Pressable>
          </View>
        </View>

        <ScrollView contentContainerStyle={[styles.list, styles.narrow, {
        paddingBottom: Math.max(insets.bottom, 28)
      }]} showsVerticalScrollIndicator={false}>
          {allowEmpty ? <GroupedSection header="Catalog View">
              <ListRow sf="square.grid.2x2.fill" icon="grid-outline" title="All Branches" subtitle="Browse all products without filtering by store stock" checked={!selectedBranchId} onPress={() => pick('')} />
            </GroupedSection> : null}

          <GroupedSection header="Store Locations" footer="Stock counts and pickup holds update immediately for your selected branch.">
            {STORE_BRANCHES.map(branch => <ListRow key={branch._id} sf="mappin.and.ellipse" icon="location-outline" title={branch.name} subtitle={`${branch.address}\n${branch.phone}`} trailing={<Text style={[Type.caption, Type.tabular, {
            color: selectedBranchId === branch._id ? colors.link : colors.muted,
            fontFamily: Fonts.sansSemi
          }]}>{branch.code}</Text>} checked={selectedBranchId === branch._id} onPress={() => pick(branch._id)} />)}
          </GroupedSection>
        </ScrollView>
      </View>
    </Modal>;
}

const styles = StyleSheet.create({
  shell: {
    flex: 1
  },
  grabber: {
    alignSelf: 'center',
    width: 36,
    height: 5,
    borderRadius: Radii.pill,
    marginBottom: 4
  },
  navBar: {
    height: 60,
    paddingHorizontal: Spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  navSide: {
    width: 60
  },
  navRight: {
    alignItems: 'flex-end'
  },
  closeCircle: {
    width: 40,
    height: 40,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  narrow: {
    width: '100%',
    maxWidth: 672,
    alignSelf: 'center'
  },
  list: {
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.sm,
    gap: Spacing.xxl
  }
});
