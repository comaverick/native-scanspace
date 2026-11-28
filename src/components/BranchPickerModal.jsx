import React from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { STORE_BRANCHES } from '@/data/catalog';
import { Radii, Spacing } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';

export function BranchPickerModal({
  visible,
  selectedBranchId,
  allowEmpty = false,
  onSelect,
  onClose
}) {
  const {
    colors
  } = useShopTheme();
  return <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={[styles.backdrop, {
      backgroundColor: colors.overlay
    }]} onPress={onClose}>
        <Pressable style={[styles.sheet, {
        backgroundColor: colors.background,
        borderColor: colors.line
      }]} onPress={e => e.stopPropagation()}>
          <View style={[styles.header, {
          borderBottomColor: colors.line
        }]}>
            <View>
              <Text style={[styles.kicker, {
              color: colors.muted
            }]}>
                Branch stock &amp; pickup
              </Text>
              <Text style={[styles.title, {
              color: colors.ink
            }]}>
                Choose a branch
              </Text>
            </View>
            <Pressable onPress={onClose} accessibilityLabel="Close branch picker" style={[styles.closeBtn, {
            backgroundColor: colors.surface
          }]}>
              <Ionicons name="close" size={20} color={colors.ink} />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.list}>
            {allowEmpty && <Pressable onPress={() => {
            onSelect('');
            onClose();
          }} style={[styles.branchRow, {
            backgroundColor: !selectedBranchId ? colors.accentSoft : colors.surface,
            borderColor: !selectedBranchId ? colors.accent : 'transparent'
          }]}>
                <View style={styles.branchCopy}>
                  <Text style={[styles.branchName, {
                color: colors.ink
              }]}>
                    All branches (browse catalog)
                  </Text>
                  <Text style={[styles.branchMeta, {
                color: colors.muted
              }]}>
                    Select a specific branch to check live pickup stock.
                  </Text>
                </View>
                {!selectedBranchId && <Ionicons name="checkmark-circle" size={22} color={colors.accent} />}
              </Pressable>}

            {STORE_BRANCHES.map(branch => {
            const selected = selectedBranchId === branch._id;
            return <Pressable key={branch._id} onPress={() => {
              onSelect(branch._id);
              onClose();
            }} style={[styles.branchRow, {
              backgroundColor: selected ? colors.accentSoft : colors.surface,
              borderColor: selected ? colors.accent : 'transparent'
            }]}>
                  <View style={styles.branchCopy}>
                    <Text style={[styles.branchName, {
                  color: colors.ink
                }]}>
                      {branch.name}{' '}
                      <Text style={{
                    color: colors.muted,
                    fontWeight: '500'
                  }}>
                        ({branch.code})
                      </Text>
                    </Text>
                    <Text style={[styles.branchMeta, {
                  color: colors.muted
                }]}>
                      {branch.address}
                    </Text>
                    <Text style={[styles.branchPhone, {
                  color: colors.muted
                }]}>
                      {branch.phone}
                    </Text>
                  </View>
                  {selected && <Ionicons name="checkmark-circle" size={22} color={colors.accent} />}
                </Pressable>;
          })}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>;
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end'
  },
  sheet: {
    maxHeight: '80%',
    borderTopLeftRadius: Radii.card,
    borderTopRightRadius: Radii.card,
    borderTopWidth: 1,
    overflow: 'hidden'
  },
  header: {
    paddingHorizontal: Spacing.xl,
    paddingVertical: Spacing.lg,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  kicker: {
    fontSize: 12,
    marginBottom: 2
  },
  title: {
    fontSize: 20,
    fontWeight: '600',
    letterSpacing: -0.4
  },
  closeBtn: {
    width: 40,
    height: 40,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  list: {
    padding: Spacing.xl,
    gap: 10,
    paddingBottom: 36
  },
  branchRow: {
    padding: Spacing.lg,
    borderRadius: Radii.cardSm,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12
  },
  branchCopy: {
    flex: 1,
    gap: 4
  },
  branchName: {
    fontSize: 15,
    fontWeight: '600'
  },
  branchMeta: {
    fontSize: 13,
    lineHeight: 18
  },
  branchPhone: {
    fontSize: 12
  }
});
