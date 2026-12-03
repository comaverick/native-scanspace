import React from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GroupedSection, ListRow } from '@/components/ui/Grouped';
import { Radii, Spacing, Type } from '@/constants/theme';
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
      paddingTop: Platform.OS === 'ios' ? 10 : insets.top
    }]}>
        {Platform.OS === 'ios' && <View style={[styles.grabber, {
        backgroundColor: colors.fillStrong
      }]} />}

        <View style={[styles.navBar, {
        borderBottomColor: colors.line
      }]}>
          <View style={styles.navSide} />
          <Text style={[Type.headline, {
          color: colors.ink
        }]}>Choose Branch</Text>
          <Pressable onPress={onClose} hitSlop={10} style={[styles.navSide, styles.navRight]}>
            <Text style={[Type.subhead, {
            color: colors.accent,
            fontWeight: '600'
          }]}>Done</Text>
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={[styles.list, {
        paddingBottom: Math.max(insets.bottom, 28)
      }]} showsVerticalScrollIndicator={false}>
          {allowEmpty ? <GroupedSection header="Catalog View" separatorInset={36}>
              <ListRow sf="square.grid.2x2" icon="grid-outline" title="All Branches" subtitle="Browse all products without filtering by store stock." checked={!selectedBranchId} onPress={() => pick('')} />
            </GroupedSection> : null}

          <GroupedSection header="Store Locations" footer="Stock counts and pickup holds update immediately for your selected branch." separatorInset={36}>
            {STORE_BRANCHES.map(branch => <ListRow key={branch._id} sf="mappin.and.ellipse" icon="location-outline" iconColor={selectedBranchId === branch._id ? colors.accent : colors.ink} title={branch.name} subtitle={`${branch.address}\n${branch.phone}`} value={branch.code} checked={selectedBranchId === branch._id} onPress={() => pick(branch._id)} />)}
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
    height: 4,
    borderRadius: Radii.pill,
    marginBottom: 6
  },
  navBar: {
    height: 48,
    paddingHorizontal: Spacing.xl,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  navSide: {
    width: 64
  },
  navRight: {
    alignItems: 'flex-end'
  },
  list: {
    padding: Spacing.xl,
    gap: 26
  }
});
