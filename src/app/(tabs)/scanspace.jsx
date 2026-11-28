import React, { useEffect, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { AppHeader } from '@/components/AppHeader';
import { Radii, Spacing } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { detectIPhoneScanCapabilities } from '@/features/scanspace/core/iphoneMath';
import { getNativeARCapabilities } from '@/modules/scanspace-arkit';
import { exportJsonFile, formatBytes, parseImportedScanSpaceJson, sampleRoom, useScanSpaceStore } from '@/features/scanspace/store';

function formatSavedDate(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString('en-PH', {
    timeZone: 'Asia/Manila',
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  }) : 'Saved space';
}

export default function ScanSpaceHubScreen() {
  const {
    colors
  } = useShopTheme();
  const draft = useScanSpaceStore(s => s.draft);
  const savedSpaces = useScanSpaceStore(s => s.savedSpaces);
  const openRoom = useScanSpaceStore(s => s.openRoom);
  const openScan = useScanSpaceStore(s => s.openScan);
  const setReviewDraft = useScanSpaceStore(s => s.setReviewDraft);
  const deleteSavedSpace = useScanSpaceStore(s => s.deleteSavedSpace);
  const [capabilities, setCapabilities] = useState(null);
  const [nativeArCaps] = useState(() => getNativeARCapabilities());
  const [startModalOpen, setStartModalOpen] = useState(false);
  const [deleteChoice, setDeleteChoice] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let active = true;
    void detectIPhoneScanCapabilities().then(caps => {
      if (active) setCapabilities(caps);
    });
    return () => {
      active = false;
    };
  }, []);
  function handleOpenCameraScan() {
    setStartModalOpen(false);
    setError('');
    router.push('/scanspace/scanner');
  }
  function handleEnterMeasurements() {
    setStartModalOpen(false);
    setError('');
    setReviewDraft(null);
    router.push('/scanspace/review');
  }
  function handleTrySample() {
    setStartModalOpen(false);
    setError('');
    openRoom(sampleRoom(), null);
    router.push('/scanspace/editor');
  }
  function handleContinueDraft() {
    if (!draft) return;
    setError('');
    openRoom(draft, null);
    router.push('/scanspace/editor');
  }
  function handleOpenSaved(space) {
    setError('');
    if (space.kind === 'room' && space.room) {
      openRoom(space.room, space.id);
      router.push('/scanspace/editor');
    } else if (space.kind === 'scan' && space.scan) {
      openScan(space.scan, space.id);
      router.push('/scanspace/scan-result');
    }
  }
  async function handleExportSaved(space) {
    setError('');
    try {
      const contents = space.kind === 'room' && space.room ? JSON.stringify(space.room, null, 2) : space.scan?.rawJson || JSON.stringify(space.scan, null, 2);
      const slug = space.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      await exportJsonFile(`scanspace-${slug || 'space'}.json`, contents);
      setNotice(`Exported "${space.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not export this space.');
    }
  }
  async function handleImportJson() {
    setStartModalOpen(false);
    setError('');
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['application/json', 'text/plain', '*/*'],
        copyToCacheDirectory: true
      });
      if (picked.canceled || !picked.assets?.length) return;
      const asset = picked.assets[0];
      let text = '';
      if (Platform.OS === 'web') {
        const res = await fetch(asset.uri);
        text = await res.text();
      } else {
        const file = new File(asset.uri);
        text = await file.text();
      }
      const imported = parseImportedScanSpaceJson(text, asset.name || '');
      if (imported.kind === 'room') {
        openRoom(imported.room, null);
        router.push('/scanspace/editor');
      } else {
        openScan(imported.scan, null);
        router.push('/scanspace/scan-result');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The selected ScanSpace file could not be opened.');
    }
  }
  return <View style={[styles.screen, {
    backgroundColor: colors.background
  }]}>
      <AppHeader showBrand={false} title="ScanSpace" />

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {/* Hero Heading */}
        <View style={styles.headingBlock}>
          <View style={styles.headingCopy}>
            <View style={[styles.deviceBadge, {
            backgroundColor: colors.accentSoft
          }]}>
              <Ionicons name="phone-portrait-outline" size={14} color={colors.accent} />
              <Text style={[styles.deviceBadgeText, {
              color: colors.accent
            }]}>
                {nativeArCaps.roomPlanSupported ? 'Apple RoomPlan LiDAR + ARKit Ready' : nativeArCaps.arkitSupported ? 'Apple ARKit Live Auto-Scan Ready' : capabilities?.captureLabel || 'iPhone Room Scanner & 3D Planner'}
              </Text>
            </View>
            <Text style={[styles.title, {
            color: colors.ink
          }]}>
              Your spaces
            </Text>
            <Text style={[styles.subtitle, {
            color: colors.muted
          }]}>
              Scan a room with your iPhone camera, try store finishes in 3D, and
              calculate exact materials.
            </Text>
          </View>

          <Pressable onPress={() => setStartModalOpen(true)} style={({
          pressed
        }) => [styles.newButton, {
          backgroundColor: colors.accent
        }, pressed && {
          opacity: 0.9
        }]}>
            <Ionicons name="add" size={20} color={colors.onAccent} />
            <Text style={[styles.newButtonText, {
            color: colors.onAccent
          }]}>
              New space
            </Text>
          </Pressable>
        </View>

        {Boolean(error) && <View style={[styles.banner, {
        backgroundColor: colors.dangerSoft,
        borderColor: colors.danger
      }]}>
            <Text style={[styles.bannerText, {
          color: colors.danger
        }]}>
              {error}
            </Text>
            <Pressable onPress={() => setError('')} hitSlop={8}>
              <Ionicons name="close" size={16} color={colors.danger} />
            </Pressable>
          </View>}

        {Boolean(notice) && <View style={[styles.banner, {
        backgroundColor: colors.successSoft,
        borderColor: colors.success
      }]}>
            <Text style={[styles.bannerText, {
          color: colors.success
        }]}>
              {notice}
            </Text>
            <Pressable onPress={() => setNotice('')} hitSlop={8}>
              <Ionicons name="close" size={16} color={colors.success} />
            </Pressable>
          </View>}

        {/* Quick Start Shortcuts */}
        <View style={styles.quickRow}>
          <Pressable onPress={handleOpenCameraScan} style={[styles.quickCard, {
          backgroundColor: colors.surface,
          borderColor: colors.line
        }]}>
            <View style={[styles.quickIcon, {
            backgroundColor: colors.accentSoft
          }]}>
              <Ionicons name="camera-outline" size={22} color={colors.accent} />
            </View>
            <Text style={[styles.quickTitle, {
            color: colors.ink
          }]}>
              iPhone Scan
            </Text>
            <Text style={[styles.quickDesc, {
            color: colors.muted
          }]}>
              {nativeArCaps.roomPlanSupported ? 'Apple RoomPlan LiDAR' : nativeArCaps.arkitSupported ? 'ARKit Live Auto-Scan' : 'Camera + Motion AR'}
            </Text>
          </Pressable>

          <Pressable onPress={handleTrySample} style={[styles.quickCard, {
          backgroundColor: colors.surface,
          borderColor: colors.line
        }]}>
            <View style={[styles.quickIcon, {
            backgroundColor: colors.background
          }]}>
              <MaterialCommunityIcons name="cube-outline" size={22} color={colors.ink} />
            </View>
            <Text style={[styles.quickTitle, {
            color: colors.ink
          }]}>
              Studio Sample
            </Text>
            <Text style={[styles.quickDesc, {
            color: colors.muted
          }]}>
              Try 3D editor now
            </Text>
          </Pressable>
        </View>

        {/* Continue Last Session */}
        {draft && <Pressable onPress={handleContinueDraft} style={[styles.draftCard, {
        backgroundColor: colors.surface
      }]}>
            <View style={[styles.roomIconBox, {
          backgroundColor: colors.background
        }]}>
              <MaterialCommunityIcons name="cube-outline" size={24} color={colors.accent} />
            </View>
            <View style={{
          flex: 1,
          gap: 3
        }}>
              <Text style={[styles.draftTitle, {
            color: colors.ink
          }]}>
                Continue last session
              </Text>
              <Text style={[styles.draftMeta, {
            color: colors.muted
          }]}>
                {draft.name || 'Your room'} · On this device
              </Text>
            </View>
            <Ionicons name="arrow-forward" size={19} color={colors.muted} />
          </Pressable>}

        {/* Saved Spaces List */}
        <View style={styles.savesSection}>
          <View style={styles.savesHeading}>
            <View>
              <Text style={[styles.sectionTitle, {
              color: colors.ink
            }]}>
                Saved spaces
              </Text>
              <Text style={[styles.sectionSub, {
              color: colors.muted
            }]}>
                Stored locally on this iPhone ({savedSpaces.length} of 30)
              </Text>
            </View>
          </View>

          {savedSpaces.length === 0 ? <View style={[styles.emptyBox, {
          borderColor: colors.line,
          backgroundColor: colors.background
        }]}>
              <Ionicons name="folder-open-outline" size={34} color={colors.muted} />
              <Text style={[styles.emptyTitle, {
            color: colors.ink
          }]}>
                No saved spaces yet
              </Text>
              <Text style={[styles.emptyDesc, {
            color: colors.muted
          }]}>
                Scan a room with your iPhone camera, enter measurements, or open
                the Studio sample room to start designing.
              </Text>
            </View> : <View style={styles.spacesList}>
              {savedSpaces.map(space => <View key={space.id} style={[styles.spaceCard, {
            backgroundColor: colors.background,
            borderColor: colors.line
          }]}>
                  <Pressable onPress={() => handleOpenSaved(space)} style={styles.spaceMain}>
                    <View style={[styles.roomIconBox, {
                backgroundColor: colors.surface
              }]}>
                      <MaterialCommunityIcons name={space.kind === 'scan' ? 'cube-scan' : 'floor-plan'} size={23} color={colors.accent} />
                    </View>
                    <View style={{
                flex: 1,
                gap: 3
              }}>
                      <Text style={[styles.spaceName, {
                  color: colors.ink
                }]} numberOfLines={1}>
                        {space.name}
                      </Text>
                      <Text style={[styles.spaceMeta, {
                  color: colors.muted
                }]}>
                        {space.floorArea ? `${space.floorArea.toFixed(1)} m² · ${space.wallCount} walls · ` : 'Imported scan · '}
                        Saved {formatSavedDate(space.updatedAt)}
                      </Text>
                      <Text style={[styles.spaceSize, {
                  color: colors.muted
                }]}>
                        {formatBytes(space.byteSize)}
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={18} color={colors.muted} />
                  </Pressable>

                  <View style={[styles.spaceFooter, {
              borderTopColor: colors.line
            }]}>
                    <Pressable onPress={() => void handleExportSaved(space)} style={styles.spaceAction}>
                      <Ionicons name="share-outline" size={16} color={colors.ink} />
                      <Text style={[styles.spaceActionText, {
                  color: colors.ink
                }]}>
                        Export JSON
                      </Text>
                    </Pressable>
                    <Pressable onPress={() => setDeleteChoice(space)} style={styles.spaceAction}>
                      <Ionicons name="trash-outline" size={16} color={colors.danger} />
                      <Text style={[styles.spaceActionText, {
                  color: colors.danger
                }]}>
                        Delete
                      </Text>
                    </Pressable>
                  </View>
                </View>)}
            </View>}
        </View>
      </ScrollView>

      {/* New Space Modal */}
      <Modal visible={startModalOpen} transparent animationType="slide" onRequestClose={() => setStartModalOpen(false)}>
        <Pressable style={[styles.backdrop, {
        backgroundColor: colors.overlay
      }]} onPress={() => setStartModalOpen(false)}>
          <Pressable style={[styles.sheet, {
          backgroundColor: colors.background,
          borderColor: colors.line
        }]} onPress={e => e.stopPropagation()}>
            <View style={styles.sheetHeader}>
              <View>
                <Text style={[styles.sheetTitle, {
                color: colors.ink
              }]}>
                  Create a space
                </Text>
                <Text style={[styles.sheetSub, {
                color: colors.muted
              }]}>
                  Choose how to get started on iPhone.
                </Text>
              </View>
              <Pressable onPress={() => setStartModalOpen(false)} style={[styles.closeBtn, {
              backgroundColor: colors.surface
            }]}>
                <Ionicons name="close" size={20} color={colors.ink} />
              </Pressable>
            </View>

            <View style={styles.methods}>
              <Pressable onPress={handleOpenCameraScan} style={[styles.methodRow, {
              borderColor: colors.accent,
              backgroundColor: colors.accentSoft
            }]}>
                <Ionicons name="camera-outline" size={24} color={colors.accent} />
                <View style={{
                flex: 1,
                gap: 2
              }}>
                  <Text style={[styles.methodTitle, {
                  color: colors.ink
                }]}>
                    Scan a room (iPhone Camera AR)
                  </Text>
                  <Text style={[styles.methodDesc, {
                  color: colors.muted
                }]}>
                    Point at floor corners &amp; ceiling using iPhone motion
                    sensors to measure your room in meters.
                  </Text>
                </View>
                <Ionicons name="arrow-forward" size={18} color={colors.accent} />
              </Pressable>

              <Pressable onPress={handleEnterMeasurements} style={[styles.methodRow, {
              borderColor: colors.line
            }]}>
                <MaterialCommunityIcons name="ruler" size={24} color={colors.ink} />
                <View style={{
                flex: 1,
                gap: 2
              }}>
                  <Text style={[styles.methodTitle, {
                  color: colors.ink
                }]}>
                    Enter measurements
                  </Text>
                  <Text style={[styles.methodDesc, {
                  color: colors.muted
                }]}>
                    Set width, length, L-shaped corners, and openings by hand.
                  </Text>
                </View>
                <Ionicons name="arrow-forward" size={18} color={colors.muted} />
              </Pressable>

              <Pressable onPress={handleTrySample} style={[styles.methodRow, {
              borderColor: colors.line
            }]}>
                <MaterialCommunityIcons name="cube-outline" size={24} color={colors.ink} />
                <View style={{
                flex: 1,
                gap: 2
              }}>
                  <Text style={[styles.methodTitle, {
                  color: colors.ink
                }]}>
                    Try Studio living room sample
                  </Text>
                  <Text style={[styles.methodDesc, {
                  color: colors.muted
                }]}>
                    Explore 3D dollhouse, finishes, furniture &amp; live material
                    estimates immediately.
                  </Text>
                </View>
                <Ionicons name="arrow-forward" size={18} color={colors.muted} />
              </Pressable>

              <Pressable onPress={() => void handleImportJson()} style={[styles.methodRow, {
              borderColor: colors.line
            }]}>
                <Ionicons name="document-outline" size={24} color={colors.ink} />
                <View style={{
                flex: 1,
                gap: 2
              }}>
                  <Text style={[styles.methodTitle, {
                  color: colors.ink
                }]}>
                    Import a ScanSpace JSON
                  </Text>
                  <Text style={[styles.methodDesc, {
                  color: colors.muted
                }]}>
                    Open a saved ScanSpace room or surface scan export file.
                  </Text>
                </View>
                <Ionicons name="arrow-forward" size={18} color={colors.muted} />
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal visible={Boolean(deleteChoice)} transparent animationType="fade" onRequestClose={() => setDeleteChoice(null)}>
        <Pressable style={[styles.backdropCenter, {
        backgroundColor: colors.overlay
      }]} onPress={() => setDeleteChoice(null)}>
          <Pressable style={[styles.dialogCard, {
          backgroundColor: colors.elevated,
          borderColor: colors.line
        }]} onPress={e => e.stopPropagation()}>
            <Text style={[styles.dialogTitle, {
            color: colors.ink
          }]}>
              Delete this space?
            </Text>
            <Text style={[styles.dialogDesc, {
            color: colors.muted
          }]}>
              “{deleteChoice?.name}” will be removed from this device.
            </Text>
            <View style={styles.dialogActions}>
              <Pressable onPress={() => setDeleteChoice(null)} style={[styles.dialogBtn, {
              borderColor: colors.line
            }]}>
                <Text style={[styles.dialogBtnText, {
                color: colors.ink
              }]}>
                  Cancel
                </Text>
              </Pressable>
              <Pressable onPress={() => {
              if (deleteChoice) deleteSavedSpace(deleteChoice.id);
              setDeleteChoice(null);
            }} style={[styles.dialogBtn, {
              backgroundColor: colors.danger,
              borderColor: colors.danger
            }]}>
                <Text style={[styles.dialogBtnText, {
                color: '#ffffff'
              }]}>
                  Delete
                </Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </View>;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1
  },
  content: {
    padding: Spacing.lg,
    paddingBottom: 44,
    gap: 20
  },
  headingBlock: {
    gap: 16
  },
  headingCopy: {
    gap: 8
  },
  deviceBadge: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: Radii.pill
  },
  deviceBadgeText: {
    fontSize: 12,
    fontWeight: '600'
  },
  title: {
    fontSize: 30,
    fontWeight: '700',
    letterSpacing: -0.9
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 21
  },
  newButton: {
    minHeight: 48,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8
  },
  newButtonText: {
    fontSize: 15,
    fontWeight: '600'
  },
  banner: {
    padding: 13,
    borderRadius: Radii.field,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10
  },
  bannerText: {
    fontSize: 13,
    flex: 1,
    lineHeight: 19
  },
  quickRow: {
    flexDirection: 'row',
    gap: 12
  },
  quickCard: {
    flex: 1,
    padding: Spacing.lg,
    borderRadius: Radii.cardSm,
    borderWidth: 1,
    gap: 6
  },
  quickIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4
  },
  quickTitle: {
    fontSize: 15,
    fontWeight: '600'
  },
  quickDesc: {
    fontSize: 12
  },
  draftCard: {
    padding: 16,
    borderRadius: Radii.card,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14
  },
  roomIconBox: {
    width: 46,
    height: 46,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center'
  },
  draftTitle: {
    fontSize: 15,
    fontWeight: '600'
  },
  draftMeta: {
    fontSize: 12
  },
  savesSection: {
    gap: 14
  },
  savesHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.3
  },
  sectionSub: {
    fontSize: 12,
    marginTop: 2
  },
  emptyBox: {
    padding: Spacing.xxl,
    borderRadius: Radii.card,
    borderWidth: 1,
    alignItems: 'center',
    gap: 8
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '600'
  },
  emptyDesc: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19
  },
  spacesList: {
    gap: 12
  },
  spaceCard: {
    borderRadius: Radii.cardSm,
    borderWidth: 1,
    overflow: 'hidden'
  },
  spaceMain: {
    padding: Spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12
  },
  spaceName: {
    fontSize: 15,
    fontWeight: '600'
  },
  spaceMeta: {
    fontSize: 12
  },
  spaceSize: {
    fontSize: 11
  },
  spaceFooter: {
    borderTopWidth: 1,
    flexDirection: 'row',
    justifyContent: 'space-around'
  },
  spaceAction: {
    flex: 1,
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6
  },
  spaceActionText: {
    fontSize: 12,
    fontWeight: '600'
  },
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end'
  },
  sheet: {
    borderTopLeftRadius: Radii.card,
    borderTopRightRadius: Radii.card,
    borderTopWidth: 1,
    padding: Spacing.xl,
    paddingBottom: 38,
    gap: 18
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12
  },
  sheetTitle: {
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.5
  },
  sheetSub: {
    fontSize: 13,
    marginTop: 4
  },
  closeBtn: {
    width: 38,
    height: 38,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  methods: {
    gap: 10
  },
  methodRow: {
    padding: 14,
    borderRadius: Radii.field,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12
  },
  methodTitle: {
    fontSize: 14,
    fontWeight: '600'
  },
  methodDesc: {
    fontSize: 12,
    lineHeight: 17
  },
  backdropCenter: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: Spacing.xl
  },
  dialogCard: {
    width: '100%',
    maxWidth: 340,
    borderRadius: Radii.card,
    borderWidth: 1,
    padding: Spacing.xl,
    gap: 12
  },
  dialogTitle: {
    fontSize: 18,
    fontWeight: '700'
  },
  dialogDesc: {
    fontSize: 14,
    lineHeight: 20
  },
  dialogActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 6
  },
  dialogBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: Radii.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center'
  },
  dialogBtnText: {
    fontSize: 14,
    fontWeight: '600'
  }
});
