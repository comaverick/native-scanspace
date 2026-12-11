import React, { useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Radii, Spacing } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { clone, distance, lShapedRoom, normalizeRoom, rectangle, surfaceAreas } from '@/features/scanspace/core/domain';
import { enhanceScanWithCloudDA3, getScanCloudSyncState, subscribeScanCloudSync, uploadRawScanCapture } from '@/features/scanspace/core/scanCloudSync';
import { useScanSpaceStore } from '@/features/scanspace/store';
import { randomUuid } from '@/lib/crypto';

export default function RoomReviewScreen() {
  const insets = useSafeAreaInsets();
  const {
    colors
  } = useShopTheme();
  const reviewDraft = useScanSpaceStore(s => s.reviewDraft);
  const openRoom = useScanSpaceStore(s => s.openRoom);
  const setReviewDraft = useScanSpaceStore(s => s.setReviewDraft);
  const [draft, setDraft] = useState(() => clone(reviewDraft || rectangle(4, 5, 2.7)));
  const [cornersExpanded, setCornersExpanded] = useState(Boolean(reviewDraft));
  const [openingsExpanded, setOpeningsExpanded] = useState(false);
  const [error, setError] = useState('');
  const [cloudSync, setCloudSync] = useState(() => getScanCloudSyncState());
  useEffect(() => subscribeScanCloudSync(setCloudSync), []);
  const isSimpleRect = draft.floorPolygon.length === 4 && draft.floorPolygon[0].x === 0 && draft.floorPolygon[0].z === 0 && draft.floorPolygon[1].z === 0 && draft.floorPolygon[3].x === 0;
  function mutate(fn) {
    setError('');
    setDraft(prev => {
      const next = clone(prev);
      fn(next);
      return next;
    });
  }
  const stats = useMemo(() => {
    try {
      return surfaceAreas(normalizeRoom(draft));
    } catch {
      return null;
    }
  }, [draft]);
  function handleSubmit() {
    try {
      const sameCapture =
        Boolean(draft.scanMesh?.rawCaptureUri) &&
        reviewDraft?.scanMesh?.rawCaptureUri === draft.scanMesh?.rawCaptureUri;
      const normalized = normalizeRoom({
        ...draft,
        ...(sameCapture && reviewDraft?.scanMesh ? { scanMesh: clone(reviewDraft.scanMesh) } : {}),
        ...(sameCapture && reviewDraft?.scanMetadata ? { scanMetadata: clone(reviewDraft.scanMetadata) } : {})
      });
      setReviewDraft(null);
      openRoom(normalized, null);
      router.replace('/scanspace/editor');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Check your room dimensions.');
    }
  }
  return <KeyboardAvoidingView style={[styles.screen, {
    backgroundColor: colors.background,
    paddingTop: Math.max(insets.top, 8)
  }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {/* Top bar */}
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
      }]}>
          Room measurements
        </Text>
        <View style={{
        width: 40
      }} />
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        <View style={styles.intro}>
          <Text style={[styles.kicker, {
          color: colors.accent
        }]}>
            Confirm your measurements
          </Text>
          <Text style={[styles.title, {
          color: colors.ink
        }]}>
            Make room for your ideas.
          </Text>
          <Text style={[styles.subtitle, {
          color: colors.muted
        }]}>
            Check the outline and ceiling height. Add doors and windows so they
            are excluded from paint estimates.
          </Text>
        </View>

        {/* Quick shape templates when creating fresh */}
        {!reviewDraft && <View style={styles.presetRow}>
            <Pressable onPress={() => setDraft(rectangle(4, 5, 2.7))} style={[styles.presetBtn, {
          backgroundColor: colors.surface,
          borderColor: colors.line
        }]}>
              <Text style={[styles.presetText, {
            color: colors.ink
          }]}>
                Rectangle (4×5 m)
              </Text>
            </Pressable>
            <Pressable onPress={() => {
          setDraft(lShapedRoom(2.7));
          setCornersExpanded(true);
        }} style={[styles.presetBtn, {
          backgroundColor: colors.surface,
          borderColor: colors.line
        }]}>
              <Text style={[styles.presetText, {
            color: colors.ink
          }]}>
                L-shaped room
              </Text>
            </Pressable>
          </View>}

        {/* Basic Fields */}
        <View style={styles.fieldGroup}>
          <Text style={[styles.label, {
          color: colors.ink
        }]}>Room name</Text>
          <TextInput style={[styles.input, {
          backgroundColor: colors.surface,
          borderColor: colors.line,
          color: colors.ink
        }]} value={draft.name} maxLength={100} onChangeText={value => mutate(r => {
          r.name = value;
        })} />
        </View>

        <View style={styles.fieldGroup}>
          <Text style={[styles.label, {
          color: colors.ink
        }]}>
            Ceiling height (m)
          </Text>
          <TextInput style={[styles.input, {
          backgroundColor: colors.surface,
          borderColor: colors.line,
          color: colors.ink
        }]} keyboardType="decimal-pad" value={String(draft.ceilingHeight)} onChangeText={val => {
          const num = parseFloat(val);
          if (Number.isFinite(num)) {
            mutate(r => {
              r.ceilingHeight = num;
            });
          }
        }} />
        </View>

        {isSimpleRect && <View style={styles.twoCol}>
            <View style={[styles.fieldGroup, {
          flex: 1
        }]}>
              <Text style={[styles.label, {
            color: colors.ink
          }]}>
                Room width (m)
              </Text>
              <TextInput style={[styles.input, {
            backgroundColor: colors.surface,
            borderColor: colors.line,
            color: colors.ink
          }]} keyboardType="decimal-pad" value={String(draft.floorPolygon[1].x)} onChangeText={val => {
            const num = parseFloat(val);
            if (Number.isFinite(num)) {
              mutate(r => {
                r.floorPolygon[1].x = num;
                r.floorPolygon[2].x = num;
              });
            }
          }} />
            </View>
            <View style={[styles.fieldGroup, {
          flex: 1
        }]}>
              <Text style={[styles.label, {
            color: colors.ink
          }]}>
                Room length (m)
              </Text>
              <TextInput style={[styles.input, {
            backgroundColor: colors.surface,
            borderColor: colors.line,
            color: colors.ink
          }]} keyboardType="decimal-pad" value={String(draft.floorPolygon[2].z)} onChangeText={val => {
            const num = parseFloat(val);
            if (Number.isFinite(num)) {
              mutate(r => {
                r.floorPolygon[2].z = num;
                r.floorPolygon[3].z = num;
              });
            }
          }} />
            </View>
          </View>}

        {/* Collapsible Room Corners */}
        <View style={[styles.accordion, {
        borderColor: colors.line,
        backgroundColor: colors.surface
      }]}>
          <Pressable onPress={() => setCornersExpanded(v => !v)} style={styles.accordionHeader}>
            <Text style={[styles.accordionTitle, {
            color: colors.ink
          }]}>
              Room corners · meters ({draft.floorPolygon.length})
            </Text>
            <Ionicons name={cornersExpanded ? 'chevron-up' : 'chevron-down'} size={18} color={colors.muted} />
          </Pressable>

          {cornersExpanded && <View style={styles.accordionBody}>
              <Text style={[styles.helperText, {
            color: colors.muted
          }]}>
                Corners follow the perimeter in order. Use this outline for
                L-shaped or scanned rooms.
              </Text>
              {draft.floorPolygon.map((p, i) => <View key={i} style={styles.cornerRow}>
                  <Text style={[styles.cornerIdx, {
              color: colors.muted
            }]}>
                    {i + 1}
                  </Text>
                  <View style={styles.coordField}>
                    <Text style={[styles.coordLabel, {
                color: colors.muted
              }]}>
                      X
                    </Text>
                    <TextInput style={[styles.coordInput, {
                backgroundColor: colors.background,
                borderColor: colors.line,
                color: colors.ink
              }]} keyboardType="numbers-and-punctuation" value={String(Math.round(p.x * 100) / 100)} onChangeText={val => {
                const num = parseFloat(val);
                if (Number.isFinite(num)) {
                  mutate(r => {
                    r.floorPolygon[i].x = num;
                  });
                }
              }} />
                  </View>
                  <View style={styles.coordField}>
                    <Text style={[styles.coordLabel, {
                color: colors.muted
              }]}>
                      Z
                    </Text>
                    <TextInput style={[styles.coordInput, {
                backgroundColor: colors.background,
                borderColor: colors.line,
                color: colors.ink
              }]} keyboardType="numbers-and-punctuation" value={String(Math.round(p.z * 100) / 100)} onChangeText={val => {
                const num = parseFloat(val);
                if (Number.isFinite(num)) {
                  mutate(r => {
                    r.floorPolygon[i].z = num;
                  });
                }
              }} />
                  </View>
                  {draft.floorPolygon.length > 3 && <Pressable onPress={() => mutate(r => {
              r.floorPolygon.splice(i, 1);
              r.walls = [];
            })} style={styles.removeCornerBtn}>
                      <Ionicons name="close" size={18} color={colors.danger} />
                    </Pressable>}
                </View>)}

              <Pressable disabled={draft.floorPolygon.length >= 32} onPress={() => mutate(r => {
            const a = r.floorPolygon[r.floorPolygon.length - 1];
            const b = r.floorPolygon[0];
            r.floorPolygon.push({
              x: Math.round((a.x + b.x) / 2 * 100) / 100,
              z: Math.round((a.z + b.z) / 2 * 100) / 100
            });
            r.walls = [];
          })} style={[styles.smallOutlineBtn, {
            borderColor: colors.line
          }]}>
                <Ionicons name="add" size={16} color={colors.ink} />
                <Text style={[styles.smallOutlineText, {
              color: colors.ink
            }]}>
                  Add corner
                </Text>
              </Pressable>
            </View>}
        </View>

        {/* Collapsible Doors & Windows */}
        <View style={[styles.accordion, {
        borderColor: colors.line,
        backgroundColor: colors.surface
      }]}>
          <Pressable onPress={() => setOpeningsExpanded(v => !v)} style={styles.accordionHeader}>
            <Text style={[styles.accordionTitle, {
            color: colors.ink
          }]}>
              Doors &amp; windows
            </Text>
            <Ionicons name={openingsExpanded ? 'chevron-up' : 'chevron-down'} size={18} color={colors.muted} />
          </Pressable>

          {openingsExpanded && <View style={styles.accordionBody}>
              <Text style={[styles.helperText, {
            color: colors.muted
          }]}>
                Offset is measured from the start of each wall. Openings are
                subtracted from paint area estimates.
              </Text>
              {draft.floorPolygon.map((p, i) => {
            const nextPt = draft.floorPolygon[(i + 1) % draft.floorPolygon.length];
            const wallLen = distance(p, nextPt);
            const wall = draft.walls[i];
            const openings = wall?.openings || [];
            return <View key={i} style={[styles.openingWallCard, {
              backgroundColor: colors.background,
              borderColor: colors.line
            }]}>
                    <View style={styles.openingWallHead}>
                      <Text style={[styles.openingWallTitle, {
                  color: colors.ink
                }]}>
                        Wall {i + 1} · {wallLen.toFixed(2)} m
                      </Text>
                      <Pressable onPress={() => mutate(r => {
                  if (!r.walls[i]) {
                    r.walls[i] = normalizeRoom(r).walls[i];
                  }
                  r.walls[i].openings.push({
                    id: randomUuid(),
                    type: 'window',
                    offset: Math.min(0.3, Math.max(0, wallLen - 0.9)),
                    bottom: 1.0,
                    width: Math.min(0.9, Math.max(0.4, wallLen * 0.3)),
                    height: 1.0
                  });
                })}>
                        <Text style={[styles.addOpeningLink, {
                    color: colors.accent
                  }]}>
                          + Add opening
                        </Text>
                      </Pressable>
                    </View>

                    {openings.map((o, k) => <View key={o.id} style={[styles.openingRow, {
                borderTopColor: colors.line
              }]}>
                        <View style={styles.openingTypeRow}>
                          {['window', 'door'].map(kind => <Pressable key={kind} onPress={() => mutate(r => {
                    r.walls[i].openings[k].type = kind;
                    if (kind === 'door') {
                      r.walls[i].openings[k].bottom = 0;
                      r.walls[i].openings[k].height = Math.min(2.1, r.ceilingHeight - 0.1);
                    }
                  })} style={[styles.typePill, {
                    backgroundColor: o.type === kind ? colors.ink : colors.surface
                  }]}>
                              <Text style={[styles.typePillText, {
                      color: o.type === kind ? colors.background : colors.muted
                    }]}>
                                {kind === 'door' ? 'Door' : 'Window'}
                              </Text>
                            </Pressable>)}
                          <Pressable onPress={() => mutate(r => {
                    r.walls[i].openings.splice(k, 1);
                  })} style={{
                    marginLeft: 'auto'
                  }}>
                            <Ionicons name="trash-outline" size={17} color={colors.danger} />
                          </Pressable>
                        </View>

                        <View style={styles.openingDimsGrid}>
                          {[['offset', 'Offset'], ['bottom', 'Bottom'], ['width', 'Width'], ['height', 'Height']].map(([field, label]) => <View key={field} style={styles.openingDimCell}>
                              <Text style={[styles.openingDimLabel, {
                      color: colors.muted
                    }]}>
                                {label} (m)
                              </Text>
                              <TextInput style={[styles.coordInput, {
                      backgroundColor: colors.surface,
                      borderColor: colors.line,
                      color: colors.ink
                    }]} keyboardType="decimal-pad" value={String(o[field])} onChangeText={val => {
                      const num = parseFloat(val);
                      if (Number.isFinite(num)) {
                        mutate(r => {
                          r.walls[i].openings[k][field] = num;
                        });
                      }
                    }} />
                            </View>)}
                        </View>
                      </View>)}
                  </View>;
          })}
            </View>}
        </View>

        {/* Live Totals */}
        {stats && <View style={[styles.totalsCard, {
        backgroundColor: colors.surface,
        borderColor: colors.line
      }]}>
            <View style={styles.totalStat}>
              <Text style={[styles.totalNum, {
            color: colors.ink
          }]}>
                {stats.floor.toFixed(1)} m²
              </Text>
              <Text style={[styles.totalSub, {
            color: colors.muted
          }]}>
                floor area
              </Text>
            </View>
            <View style={[styles.totalDivider, {
          backgroundColor: colors.line
        }]} />
            <View style={styles.totalStat}>
              <Text style={[styles.totalNum, {
            color: colors.ink
          }]}>
                {stats.wallNet.toFixed(1)} m²
              </Text>
              <Text style={[styles.totalSub, {
            color: colors.muted
          }]}>
                paintable walls
              </Text>
            </View>
          </View>}

        <Text style={[styles.disclaimer, {
        color: colors.muted
      }]}>
          Phone measurements are estimates. Confirm critical dimensions with a
          tape measure before buying.
        </Text>

        {Boolean(draft.scanMesh?.rawCaptureUri) && cloudSync.status !== 'idle' && (() => {
          const isErr = cloudSync.status === 'error' || cloudSync.status === 'enhance_error';
          const isDone = cloudSync.status === 'synced' || cloudSync.status === 'enhanced';
          const label = cloudSync.status === 'uploading'
            ? `Uploading raw scan${cloudSync.bundleBytes ? ` (${(cloudSync.bundleBytes / (1024 * 1024)).toFixed(1)} MB)` : ''}…`
            : cloudSync.status === 'enhancing'
              ? 'Enhancing 3D room with Depth Anything 3…'
              : cloudSync.status === 'enhanced'
                ? 'Enhanced with Depth Anything 3 (Cloud)'
                : cloudSync.status === 'synced'
                  ? `Synced raw scan to cloud (${(cloudSync.bundleBytes / (1024 * 1024)).toFixed(1)} MB)`
                  : cloudSync.status === 'enhance_error'
                    ? 'DA3 cloud enhance failed · Tap to retry'
                    : 'Cloud sync failed · Tap to retry';
          const iconName = isDone ? 'cloud-done-outline' : isErr ? 'cloud-offline-outline' : 'cloud-upload-outline';
          return <Pressable disabled={!isErr} onPress={() => {
            const onEnhanced = enhancedMesh => {
              useScanSpaceStore.getState().applyEnhancedScanMesh(draft.scanMesh?.rawCaptureUri, enhancedMesh);
            };
            if (cloudSync.status === 'enhance_error' && cloudSync.scanId && cloudSync.bundlePath) {
              void enhanceScanWithCloudDA3({
                scanId: cloudSync.scanId,
                bundlePath: cloudSync.bundlePath,
                room: draft,
                onEnhanced
              });
            } else if (cloudSync.status === 'error') {
              void uploadRawScanCapture(draft, { onEnhanced });
            }
          }} style={[styles.cloudSyncChip, {
            backgroundColor: isErr ? colors.dangerSoft : colors.surface,
            borderColor: isErr ? colors.danger : colors.line
          }]}>
            <Ionicons name={iconName} size={16} color={isErr ? colors.danger : colors.accent} />
            <Text style={[styles.cloudSyncText, {
              color: isErr ? colors.danger : colors.ink
            }]}>
              {label}
            </Text>
          </Pressable>;
        })()}

        {Boolean(error) && <View style={[styles.errorBox, {
        backgroundColor: colors.dangerSoft
      }]}>
            <Text style={[styles.errorText, {
          color: colors.danger
        }]}>
              {error}
            </Text>
          </View>}

        <Pressable onPress={handleSubmit} style={[styles.primaryBtn, {
        backgroundColor: colors.accent
      }]}>
          <Text style={[styles.primaryBtnText, {
          color: colors.onAccent
        }]}>
            Open 3D room editor
          </Text>
          <Ionicons name="arrow-forward" size={18} color={colors.onAccent} />
        </Pressable>
      </ScrollView>
    </KeyboardAvoidingView>;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1
  },
  topBar: {
    paddingHorizontal: Spacing.lg,
    paddingBottom: 10,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  roundBtn: {
    width: 40,
    height: 40,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  topTitle: {
    fontSize: 16,
    fontWeight: '600'
  },
  content: {
    padding: Spacing.lg,
    paddingBottom: 48,
    gap: 16
  },
  intro: {
    gap: 6
  },
  kicker: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.6
  },
  title: {
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: -0.6
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 20
  },
  presetRow: {
    flexDirection: 'row',
    gap: 10
  },
  presetBtn: {
    flex: 1,
    minHeight: 42,
    borderRadius: Radii.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10
  },
  presetText: {
    fontSize: 13,
    fontWeight: '600'
  },
  fieldGroup: {
    gap: 6
  },
  label: {
    fontSize: 13,
    fontWeight: '600'
  },
  input: {
    minHeight: 46,
    borderRadius: Radii.field,
    borderWidth: 1,
    paddingHorizontal: 14,
    fontSize: 15
  },
  twoCol: {
    flexDirection: 'row',
    gap: 12
  },
  accordion: {
    borderRadius: Radii.cardSm,
    borderWidth: 1,
    overflow: 'hidden'
  },
  accordionHeader: {
    padding: Spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  accordionTitle: {
    fontSize: 14,
    fontWeight: '600'
  },
  accordionBody: {
    paddingHorizontal: Spacing.lg,
    paddingBottom: Spacing.lg,
    gap: 10
  },
  helperText: {
    fontSize: 12,
    lineHeight: 17
  },
  cornerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  cornerIdx: {
    width: 22,
    fontSize: 13,
    fontWeight: '700'
  },
  coordField: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6
  },
  coordLabel: {
    fontSize: 12,
    fontWeight: '600'
  },
  coordInput: {
    flex: 1,
    minHeight: 38,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 10,
    fontSize: 14
  },
  removeCornerBtn: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center'
  },
  smallOutlineBtn: {
    minHeight: 40,
    borderRadius: Radii.pill,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 4
  },
  smallOutlineText: {
    fontSize: 13,
    fontWeight: '600'
  },
  openingWallCard: {
    borderRadius: Radii.field,
    borderWidth: 1,
    padding: 12,
    gap: 10
  },
  openingWallHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  openingWallTitle: {
    fontSize: 13,
    fontWeight: '700'
  },
  addOpeningLink: {
    fontSize: 12,
    fontWeight: '600'
  },
  openingRow: {
    borderTopWidth: 1,
    paddingTop: 10,
    gap: 10
  },
  openingTypeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  typePill: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: Radii.pill
  },
  typePillText: {
    fontSize: 12,
    fontWeight: '600'
  },
  openingDimsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8
  },
  openingDimCell: {
    width: '47.5%',
    gap: 4
  },
  openingDimLabel: {
    fontSize: 11
  },
  totalsCard: {
    borderRadius: Radii.cardSm,
    borderWidth: 1,
    padding: Spacing.lg,
    flexDirection: 'row',
    alignItems: 'center'
  },
  totalStat: {
    flex: 1,
    alignItems: 'center',
    gap: 2
  },
  totalNum: {
    fontSize: 22,
    fontWeight: '700'
  },
  totalSub: {
    fontSize: 12
  },
  totalDivider: {
    width: 1,
    height: 36
  },
  disclaimer: {
    fontSize: 12,
    lineHeight: 18
  },
  cloudSyncChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: Radii.field,
    borderWidth: 1
  },
  cloudSyncText: {
    fontSize: 12.5,
    fontWeight: '600',
    flex: 1
  },
  errorBox: {
    padding: 12,
    borderRadius: Radii.field
  },
  errorText: {
    fontSize: 13
  },
  primaryBtn: {
    minHeight: 50,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8
  },
  primaryBtnText: {
    fontSize: 15,
    fontWeight: '700'
  }
});
