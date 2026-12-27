import React from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { Sheet } from '@/components/ui/Sheet';
import { GroupedSection, ListRow } from '@/components/ui/Grouped';
import { Type } from '@/constants/theme';
import { STORE_BRANCHES } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';

export function BranchPickerModal({ visible, selectedBranchId, allowEmpty = false, onSelect, onClose }) {
  const { colors } = useShopTheme();

  function pick(id) {
    haptics.select();
    onSelect(id);
    onClose();
  }

  return <Sheet visible={visible} title="Pickup branch" onClose={onClose}>
      <ScrollView contentContainerStyle={styles.list} showsVerticalScrollIndicator={false}>
        <GroupedSection>
          {STORE_BRANCHES.map(branch => <ListRow key={branch._id} sf="mappin.and.ellipse" icon="location-outline" title={branch.name} subtitle={`${branch.address}\n${branch.phone}`} checked={selectedBranchId === branch._id} onPress={() => pick(branch._id)} />)}
        </GroupedSection>
        {allowEmpty ? <GroupedSection>
            <ListRow sf="square.grid.2x2.fill" icon="grid-outline" title="All branches" subtitle="Every product, without the stock of one branch" checked={!selectedBranchId} onPress={() => pick('')} />
          </GroupedSection> : null}
        <Text style={[Type.footnote, { color: colors.muted }]}>Stock and pickups are for the branch you choose</Text>
      </ScrollView>
    </Sheet>;
}

const styles = StyleSheet.create({ list: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 28, gap: 16 } });
