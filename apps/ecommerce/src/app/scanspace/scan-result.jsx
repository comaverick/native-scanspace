import React, { useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ProductVisual } from '@/components/ProductVisual';
import { Radii, Spacing } from '@/constants/theme';
import { formatPrice, getCatalogForBranch } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { ScanMeshViewport3D } from '@/features/scanspace/components/ScanMeshViewport3D';
import { defaultFinishSelections, floorFinishes, paintColors, paintFinishes, sanitizeScanCustomization } from '@/features/scanspace/core/finishCatalog';
import { exportJsonFile, useScanSpaceStore } from '@/features/scanspace/store';
import { useReservationCart } from '@/store/cartStore';
import { computeReservedStockMap, useReservationsStore } from '@/store/reservationsStore';

export default function ScanResultScreen() {
  const insets = useSafeAreaInsets();
  const {
    colors
  } = useShopTheme();
  const scan = useScanSpaceStore(s => s.activeScan);
  const updateCustomization = useScanSpaceStore(s => s.updateActiveScanCustomization);
  const saveCurrentScanToDevice = useScanSpaceStore(s => s.saveCurrentScanToDevice);
  const branchId = useReservationCart(s => s.branchId);
  const addItems = useReservationCart(s => s.addItems);
  const reservations = useReservationsStore(s => s.records);
  const [surfaceTab, setSurfaceTab] = useState('walls');
  const [selections, setSelections] = useState(() => ({
    ...defaultFinishSelections(),
    ...(sanitizeScanCustomization(scan?.customization) || {})
  }));
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const reservedMap = useMemo(() => computeReservedStockMap(reservations), [reservations]);
  const catalog = useMemo(() => getCatalogForBranch(branchId, reservedMap), [branchId, reservedMap]);
  const appliedList = useMemo(() => {
    const applied = sanitizeScanCustomization(scan?.customization);
    if (!applied) return [];
    const results = [];
    if (applied.walls) {
      const paintMatch = catalog.find(p => p.scanSpace?.materialType === 'paint' && p.scanSpace.color?.toLowerCase() === applied.walls?.color && p.scanSpace.paintFinish === applied.walls?.finish) || catalog.find(p => p.scanSpace?.materialType === 'paint' && p.scanSpace.color?.toLowerCase() === applied.walls?.color);
      const colorName = paintColors.find(c => c.color === applied.walls?.color)?.name || 'Saved color';
      results.push({
        key: 'walls',
        surfaceLabel: 'Walls',
        name: `${colorName} paint · ${applied.walls.finish}`,
        color: applied.walls.color,
        product: paintMatch
      });
    }
    if (applied.floor) {
      const floorMatch = catalog.find(p => ['wood', 'tile', 'vinyl'].includes(p.scanSpace?.materialType || '') && p.scanSpace?.floorFinishId === applied.floor?.finishId);
      const floorDef = floorFinishes.find(f => f.id === applied.floor?.finishId);
      results.push({
        key: 'floor',
        surfaceLabel: 'Floor',
        name: `${floorDef?.name || 'Flooring'} (${applied.floor.direction})`,
        color: floorDef?.color || '#b99d7a',
        product: floorMatch
      });
    }
    return results;
  }, [scan?.customization, catalog]);
  if (!scan) {
    return <View style={[styles.emptyWrap, {
      backgroundColor: colors.background,
      paddingTop: insets.top + 32
    }]}>
        <Text style={[styles.title, {
        color: colors.ink
      }]}>No scan loaded</Text>
        <Pressable onPress={() => router.back()} style={[styles.primaryBtn, {
        backgroundColor: colors.accent
      }]}>
          <Text style={[styles.primaryBtnText, {
          color: colors.onAccent
        }]}>
            Back to ScanSpace
          </Text>
        </Pressable>
      </View>;
  }
  function handleApplyCurrent() {
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    updateCustomization({
      version: 1,
      ...(scan?.customization || {}),
      [surfaceTab]: selections[surfaceTab]
    });
    setNotice(`${surfaceTab === 'walls' ? 'Wall paint' : 'Flooring'} applied to your scan.`);
  }
  function handleAddAppliedToCart() {
    const matched = appliedList.filter(item => item.product);
    if (!matched.length) return;
    addItems(matched.map(item => ({
      product: {
        id: item.product._id,
        name: item.product.name,
        price: item.product.sellingPrice,
        unit: item.product.unit
      },
      quantity: 1
    })));
    setNotice(`${matched.length} applied finish added to your reservation cart.`);
  }
  async function handleExport() {
    if (!scan) return;
    setError('');
    try {
      await exportJsonFile(`scanspace-scan-${Date.now()}.json`, JSON.stringify({
        format: 'scanspace-scan',
        version: 1,
        exportedAt: new Date().toISOString(),
        scan
      }, null, 2));
      setNotice('Scan exported as JSON.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not export scan.');
    }
  }
  return <View style={[styles.screen, {
    backgroundColor: colors.background,
    paddingTop: Math.max(insets.top, 8)
  }]}>
      <View style={[styles.topBar, {
      borderBottomColor: colors.line
    }]}>
        <Pressable onPress={() => router.back()} style={[styles.roundBtn, {
        backgroundColor: colors.surface
      }]}>
          <Ionicons name="arrow-back" size={20} color={colors.ink} />
        </Pressable>
        <Text style={[styles.topTitle, {
        color: colors.ink
      }]} numberOfLines={1}>
          {scan.name}
        </Text>
        <Pressable onPress={() => {
        saveCurrentScanToDevice();
        setNotice('Saved to this iPhone.');
      }} style={[styles.savePill, {
        backgroundColor: colors.accent
      }]}>
          <Text style={[styles.savePillText, {
          color: colors.onAccent
        }]}>
            Save
          </Text>
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {/* Real Three.js PBR 3D Surface Preview */}
        <ScanMeshViewport3D customization={scan.customization} triangleCount={scan.triangleCount} colorCoverage={scan.colorCoverage} />

        {Boolean(notice) && <View style={[styles.banner, {
        backgroundColor: colors.successSoft,
        borderColor: colors.success
      }]}>
            <Text style={[styles.bannerText, {
          color: colors.success
        }]}>
              {notice}
            </Text>
          </View>}

        {Boolean(error) && <View style={[styles.banner, {
        backgroundColor: colors.dangerSoft,
        borderColor: colors.danger
      }]}>
            <Text style={[styles.bannerText, {
          color: colors.danger
        }]}>
              {error}
            </Text>
          </View>}

        {/* Room Customization Panel */}
        <View style={[styles.card, {
        backgroundColor: colors.surface,
        borderColor: colors.line
      }]}>
          <View style={styles.cardHeader}>
            <View>
              <Text style={[styles.cardTitle, {
              color: colors.ink
            }]}>
                Customize your room
              </Text>
              <Text style={[styles.cardSub, {
              color: colors.muted
            }]}>
                Explore a new palette and finish.
              </Text>
            </View>
            <Pressable onPress={() => {
            setSelections(defaultFinishSelections());
            updateCustomization(null);
            setNotice('Captured finishes restored.');
          }} style={[styles.roundBtn, {
            backgroundColor: colors.background
          }]}>
              <Ionicons name="refresh" size={18} color={colors.ink} />
            </Pressable>
          </View>

          <View style={styles.segRow}>
            {[['walls', 'Walls'], ['floor', 'Flooring']].map(([id, label]) => <Pressable key={id} onPress={() => setSurfaceTab(id)} style={[styles.segBtn, {
            backgroundColor: surfaceTab === id ? colors.ink : colors.background
          }]}>
                <Text style={[styles.segText, {
              color: surfaceTab === id ? colors.background : colors.ink
            }]}>
                  {label}
                </Text>
              </Pressable>)}
          </View>

          {surfaceTab === 'walls' ? <>
              <View style={styles.swatchRow}>
                {paintColors.map(choice => {
              const active = selections.walls.color === choice.color;
              return <Pressable key={choice.id} onPress={() => setSelections(prev => ({
                ...prev,
                walls: {
                  ...prev.walls,
                  color: choice.color
                }
              }))} style={[styles.swatch, {
                backgroundColor: choice.color,
                borderColor: active ? colors.accent : colors.line,
                borderWidth: active ? 2.5 : 1
              }]}>
                      {active && <Ionicons name="checkmark" size={16} color={choice.id === 'forest' || choice.id === 'slate' ? '#fff' : '#111'} />}
                    </Pressable>;
            })}
              </View>

              <View style={styles.segRow}>
                {paintFinishes.map(finish => <Pressable key={finish} onPress={() => setSelections(prev => ({
              ...prev,
              walls: {
                ...prev.walls,
                finish
              }
            }))} style={[styles.finishPill, {
              backgroundColor: selections.walls.finish === finish ? colors.accentSoft : colors.background,
              borderColor: selections.walls.finish === finish ? colors.accent : colors.line
            }]}>
                    <Text style={[styles.finishPillText, {
                color: selections.walls.finish === finish ? colors.accent : colors.ink
              }]}>
                      {finish}
                    </Text>
                  </Pressable>)}
              </View>
            </> : <>
              <View style={styles.floorGrid}>
                {floorFinishes.map(f => {
              const active = selections.floor.finishId === f.id;
              return <Pressable key={f.id} onPress={() => setSelections(prev => ({
                ...prev,
                floor: {
                  ...prev.floor,
                  finishId: f.id
                }
              }))} style={[styles.floorItem, {
                backgroundColor: active ? colors.accentSoft : colors.background,
                borderColor: active ? colors.accent : colors.line
              }]}>
                      <View style={[styles.floorDot, {
                  backgroundColor: f.color
                }]} />
                      <View style={{
                  flex: 1
                }}>
                        <Text style={[styles.floorName, {
                    color: colors.ink
                  }]} numberOfLines={1}>
                          {f.name}
                        </Text>
                        <Text style={[styles.floorKind, {
                    color: colors.muted
                  }]}>
                          {f.kind}
                        </Text>
                      </View>
                    </Pressable>;
            })}
              </View>

              <View style={styles.segRow}>
                {['lengthwise', 'crosswise'].map(dir => <Pressable key={dir} onPress={() => setSelections(prev => ({
              ...prev,
              floor: {
                ...prev.floor,
                direction: dir
              }
            }))} style={[styles.finishPill, {
              backgroundColor: selections.floor.direction === dir ? colors.accentSoft : colors.background,
              borderColor: selections.floor.direction === dir ? colors.accent : colors.line
            }]}>
                    <Text style={[styles.finishPillText, {
                color: selections.floor.direction === dir ? colors.accent : colors.ink
              }]}>
                      {dir[0].toUpperCase() + dir.slice(1)}
                    </Text>
                  </Pressable>)}
              </View>
            </>}

          <Pressable onPress={handleApplyCurrent} style={[styles.primaryBtn, {
          backgroundColor: colors.accent
        }]}>
            <MaterialCommunityIcons name="format-paint" size={18} color={colors.onAccent} />
            <Text style={[styles.primaryBtnText, {
            color: colors.onAccent
          }]}>
              Apply to room
            </Text>
          </Pressable>
        </View>

        {/* Applied Store Items */}
        <View style={[styles.card, {
        backgroundColor: colors.surface,
        borderColor: colors.line
      }]}>
          <Text style={[styles.cardTitle, {
          color: colors.ink
        }]}>
            Applied items ({appliedList.length})
          </Text>
          {appliedList.length === 0 ? <Text style={[styles.cardSub, {
          color: colors.muted
        }]}>
              Apply paint or flooring above to match Anchor Hardware store
              products.
            </Text> : <>
              {appliedList.map(item => <View key={item.key} style={[styles.appliedRow, {
            backgroundColor: colors.background
          }]}>
                  <View style={styles.appliedThumb}>
                    <ProductVisual product={item.product || {
                name: item.name,
                scanSpace: {
                  enabled: true,
                  materialType: item.key === 'floor' ? 'wood' : 'paint',
                  color: item.color
                }
              }} size={28} />
                  </View>
                  <View style={{
              flex: 1,
              gap: 2
            }}>
                    <Text style={[styles.floorName, {
                color: colors.ink
              }]} numberOfLines={2}>
                      {item.product?.name || item.name}
                    </Text>
                    <Text style={[styles.floorKind, {
                color: colors.muted
              }]}>
                      {item.surfaceLabel}
                      {item.product ? ` · ${formatPrice(item.product.sellingPrice)} / ${item.product.unit}` : ''}
                    </Text>
                  </View>
                </View>)}

              <Pressable disabled={!appliedList.some(i => i.product)} onPress={handleAddAppliedToCart} style={[styles.primaryBtn, {
            backgroundColor: colors.accent
          }]}>
                <Ionicons name="cart-outline" size={18} color={colors.onAccent} />
                <Text style={[styles.primaryBtnText, {
              color: colors.onAccent
            }]}>
                  Add applied finishes to cart
                </Text>
              </Pressable>
            </>}
        </View>

        <Pressable onPress={() => void handleExport()} style={[styles.outlineBtn, {
        borderColor: colors.line
      }]}>
          <Ionicons name="share-outline" size={18} color={colors.ink} />
          <Text style={[styles.outlineBtnText, {
          color: colors.ink
        }]}>
            Export scan + design JSON
          </Text>
        </Pressable>
      </ScrollView>
    </View>;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1
  },
  emptyWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 16
  },
  title: {
    fontSize: 20,
    fontWeight: '700'
  },
  topBar: {
    paddingHorizontal: Spacing.lg,
    paddingBottom: 10,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10
  },
  roundBtn: {
    width: 38,
    height: 38,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  topTitle: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center'
  },
  savePill: {
    height: 36,
    paddingHorizontal: 14,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  savePillText: {
    fontSize: 13,
    fontWeight: '700'
  },
  content: {
    padding: Spacing.lg,
    paddingBottom: 48,
    gap: 16
  },
  banner: {
    padding: 12,
    borderRadius: Radii.field,
    borderWidth: 1
  },
  bannerText: {
    fontSize: 13,
    fontWeight: '500'
  },
  card: {
    padding: Spacing.lg,
    borderRadius: Radii.card,
    borderWidth: 1,
    gap: 14
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  cardTitle: {
    fontSize: 17,
    fontWeight: '700'
  },
  cardSub: {
    fontSize: 12,
    marginTop: 2
  },
  segRow: {
    flexDirection: 'row',
    gap: 8
  },
  segBtn: {
    flex: 1,
    minHeight: 40,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  segText: {
    fontSize: 13,
    fontWeight: '600'
  },
  swatchRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10
  },
  swatch: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center'
  },
  finishPill: {
    flex: 1,
    minHeight: 36,
    borderRadius: Radii.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center'
  },
  finishPillText: {
    fontSize: 12,
    fontWeight: '600'
  },
  floorGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8
  },
  floorItem: {
    width: '48.2%',
    padding: 10,
    borderRadius: Radii.field,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9
  },
  floorDot: {
    width: 28,
    height: 28,
    borderRadius: 8
  },
  floorName: {
    fontSize: 13,
    fontWeight: '600'
  },
  floorKind: {
    fontSize: 11
  },
  appliedRow: {
    padding: 10,
    borderRadius: Radii.field,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10
  },
  appliedThumb: {
    width: 44,
    height: 44,
    borderRadius: 10,
    overflow: 'hidden'
  },
  primaryBtn: {
    minHeight: 48,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16
  },
  primaryBtnText: {
    fontSize: 14,
    fontWeight: '700'
  },
  outlineBtn: {
    minHeight: 46,
    borderRadius: Radii.pill,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8
  },
  outlineBtnText: {
    fontSize: 14,
    fontWeight: '600'
  }
});
