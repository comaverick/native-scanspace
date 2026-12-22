import React, { useEffect, useState } from 'react';
import { ActionSheetIOS, Alert, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, Stack } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { HeaderActions } from '@/components/HeaderActions';
import { EmptyState, GroupedSection, ListRow } from '@/components/ui/Grouped';
import { Icon } from '@/components/ui/Icon';
import { PressableScale } from '@/components/ui/PressableScale';
import { Radii, Spacing, Type } from '@/constants/theme';
import { detectIPhoneScanCapabilities } from '@/features/scanspace/core/iphoneMath';
import { listLaptopRooms, openLaptopRoom } from '@/features/scanspace/core/laptopRooms';
import { exportJsonFile, formatBytes, parseImportedScanSpaceJson, sampleRoom, useScanSpaceStore } from '@/features/scanspace/store';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { getNativeARCapabilities } from '@/modules/scanspace-arkit';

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
  const insets = useSafeAreaInsets();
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
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // (web build on the laptop only: the rooms the laptop viewer shows)
  const [laptopRooms, setLaptopRooms] = useState([]);
  useEffect(() => {
    let active = true;
    void listLaptopRooms().then(rooms => {
      if (active) setLaptopRooms(rooms);
    });
    return () => {
      active = false;
    };
  }, []);

  async function handleOpenLaptopRoom(entry) {
    setError('');
    try {
      openRoom(await openLaptopRoom(entry.key, entry.name), null);
      router.push('/scanspace/editor');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'This room could not be opened.');
    }
  }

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

  // The newest scanned room: a scan not saved yet (the open draft) is the newest; else the saved scan room changed last.
  // Opening it also fetches what the cloud has made of it since (newer pieces and solid furniture).
  const scanRooms = savedSpaces.filter(s => s.kind === 'room' && s.room?.scanMesh)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const draftIsNewScan = Boolean(draft?.scanMesh?.rawCaptureUri)
    && !scanRooms.some(s => s.room.scanMesh.rawCaptureUri === draft.scanMesh.rawCaptureUri);
  const latestScan = draftIsNewScan ? { room: draft, id: null } : scanRooms[0] ? { room: scanRooms[0].room, id: scanRooms[0].id } : null;

  function handleViewLatestScan() {
    if (!latestScan) return;
    setError('');
    openRoom(latestScan.room, latestScan.id);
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
      haptics.success();
      setNotice(`Exported "${space.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not export this space.');
    }
  }

  function confirmDeleteSpace(space) {
    if (Platform.OS === 'web') {
      deleteSavedSpace(space.id);
      return;
    }
    Alert.alert('Delete Space?', `“${space.name}” will be removed from this device.`, [{
      text: 'Cancel',
      style: 'cancel'
    }, {
      text: 'Delete',
      style: 'destructive',
      onPress: () => {
        haptics.warning();
        deleteSavedSpace(space.id);
      }
    }]);
  }

  function openSpaceActions(space) {
    haptics.tap();
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions({
        title: space.name,
        options: ['Open in 3D Editor', 'Export JSON', 'Delete Space', 'Cancel'],
        destructiveButtonIndex: 2,
        cancelButtonIndex: 3
      }, index => {
        if (index === 0) handleOpenSaved(space);
        else if (index === 1) void handleExportSaved(space);
        else if (index === 2) confirmDeleteSpace(space);
      });
      return;
    }
    Alert.alert(space.name, 'Choose an action for this space.', [{
      text: 'Open',
      onPress: () => handleOpenSaved(space)
    }, {
      text: 'Export JSON',
      onPress: () => void handleExportSaved(space)
    }, {
      text: 'Delete',
      style: 'destructive',
      onPress: () => confirmDeleteSpace(space)
    }, {
      text: 'Cancel',
      style: 'cancel'
    }]);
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

  const deviceStatus = nativeArCaps.roomPlanSupported ? 'ROOMPLAN LIDAR · ARKIT READY' : nativeArCaps.arkitSupported ? (nativeArCaps.neuralDepthAvailable ? 'ARKIT + NEURAL DEPTH READY' : 'ARKIT 3D SCAN READY') : (capabilities?.captureLabel || 'IPHONE ROOM SCANNER').toUpperCase();

  return <>
      <Stack.Title large>ScanSpace</Stack.Title>
      <HeaderActions />

      <ScrollView style={[styles.screen, {
      backgroundColor: colors.background
    }]} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {/* Unboxed Editorial Intro */}
        <View style={styles.intro}>
          <Text style={[Type.caption2, styles.eyebrow, {
          color: colors.accent
        }]}>{deviceStatus}</Text>
          <Text style={[Type.title2, {
          color: colors.ink
        }]}>
            Measure, preview, and estimate in 3D.
          </Text>
          <Text style={[Type.callout, {
          color: colors.muted
        }]}>
            Scan a room with your iPhone camera, test store finishes on walls and floors, and calculate exact materials.
          </Text>
          <PressableScale haptic onPress={() => setStartModalOpen(true)} style={[styles.primaryBtn, {
          backgroundColor: colors.accent
        }]}>
            <Icon sf="plus" ion="add" size={16} weight="semibold" color={colors.onAccent} />
            <Text style={[Type.subhead, styles.primaryBtnText, {
            color: colors.onAccent
          }]}>New Space</Text>
          </PressableScale>
        </View>

        {Boolean(error) && <View style={[styles.banner, {
        backgroundColor: colors.dangerSoft
      }]}>
            <Text style={[Type.footnote, styles.bannerText, {
          color: colors.danger
        }]}>{error}</Text>
            <Pressable onPress={() => setError('')} hitSlop={8}>
              <Icon sf="xmark" ion="close" size={14} color={colors.danger} />
            </Pressable>
          </View>}

        {Boolean(notice) && <View style={[styles.banner, {
        backgroundColor: colors.successSoft
      }]}>
            <Text style={[Type.footnote, styles.bannerText, {
          color: colors.success
        }]}>{notice}</Text>
            <Pressable onPress={() => setNotice('')} hitSlop={8}>
              <Icon sf="xmark" ion="close" size={14} color={colors.success} />
            </Pressable>
          </View>}

        {/* Two Calm Monochrome Shortcut Tiles */}
        <View style={styles.quickRow}>
          <PressableScale haptic onPress={handleOpenCameraScan} style={[styles.quickCard, {
          backgroundColor: colors.surface
        }]}>
            <Icon sf="camera.viewfinder" ion="camera-outline" size={24} weight="regular" color={colors.ink} />
            <View style={styles.quickCopy}>
              <Text style={[Type.headline, {
              color: colors.ink
            }]}>iPhone Scan</Text>
              <Text style={[Type.caption, {
              color: colors.muted
            }]} numberOfLines={2}>
                {nativeArCaps.roomPlanSupported ? 'RoomPlan LiDAR' : nativeArCaps.arkitSupported ? (nativeArCaps.neuralDepthAvailable ? 'ARKit Neural Depth' : 'ARKit 3D Scan') : 'Camera + Motion'}
              </Text>
            </View>
          </PressableScale>

          <PressableScale haptic onPress={handleTrySample} style={[styles.quickCard, {
          backgroundColor: colors.surface
        }]}>
            <Icon sf="cube.transparent" ion="cube-outline" size={24} weight="regular" color={colors.ink} />
            <View style={styles.quickCopy}>
              <Text style={[Type.headline, {
              color: colors.ink
            }]}>Studio Sample</Text>
              <Text style={[Type.caption, {
              color: colors.muted
            }]} numberOfLines={2}>
                Try 3D editor now
              </Text>
            </View>
          </PressableScale>
        </View>

        {laptopRooms.length > 0 ? <GroupedSection header="Laptop Rooms" footer="The rooms of the laptop viewer, opened as the phone opens a cloud room." separatorInset={36}>
            {laptopRooms.map(entry => <ListRow key={entry.key} sf="viewfinder" icon="scan-outline" title={entry.name} subtitle="Cloud scan · laptop files" chevron onPress={() => {
          haptics.tap();
          void handleOpenLaptopRoom(entry);
        }} />)}
          </GroupedSection> : null}

        {latestScan ? <GroupedSection header="Latest Scan" separatorInset={36}>
            <ListRow sf="viewfinder" icon="scan-outline" title="View Latest Scan" subtitle={`${latestScan.room.name || 'Your room'} · newest pieces from the cloud`} chevron onPress={() => {
          haptics.tap();
          handleViewLatestScan();
        }} />
          </GroupedSection> : null}

        {/* Continue Last Session */}
        {draft ? <GroupedSection header="Recent Draft" separatorInset={36}>
            <ListRow sf="cube" icon="cube-outline" title="Continue Last Session" subtitle={`${draft.name || 'Your room'} · Saved on this device`} chevron onPress={() => {
          haptics.tap();
          handleContinueDraft();
        }} />
          </GroupedSection> : null}

        {/* Saved Spaces */}
        {savedSpaces.length > 0 ? <GroupedSection header={`Saved Spaces · ${savedSpaces.length} of 30`} footer="Tap a space to open it in 3D, or tap ••• to export JSON or delete." separatorInset={52}>
            {savedSpaces.map(space => <Pressable key={space.id} onPress={() => {
          haptics.tap();
          handleOpenSaved(space);
        }} onLongPress={() => openSpaceActions(space)} style={({
          pressed
        }) => [styles.spaceRow, pressed && {
          opacity: 0.6
        }]}>
                <View style={[styles.spaceIcon, {
            backgroundColor: colors.surface
          }]}>
                  <Icon sf={space.kind === 'scan' ? 'viewfinder' : 'square.split.2x2'} ion={space.kind === 'scan' ? 'scan-outline' : 'grid-outline'} size={18} color={colors.ink} />
                </View>

                <View style={styles.spaceCopy}>
                  <Text style={[Type.body, styles.spaceName, {
              color: colors.ink
            }]} numberOfLines={1}>
                    {space.name}
                  </Text>
                  <Text style={[Type.footnote, {
              color: colors.muted
            }]} numberOfLines={1}>
                    {space.floorArea ? `${space.floorArea.toFixed(1)} m² · ${space.wallCount} walls · ` : 'Imported scan · '}
                    {formatSavedDate(space.updatedAt)} · {formatBytes(space.byteSize)}
                  </Text>
                </View>

                <Pressable onPress={() => openSpaceActions(space)} hitSlop={10} accessibilityLabel={`Options for ${space.name}`} style={styles.moreBtn}>
                  <Icon sf="ellipsis" ion="ellipsis-horizontal" size={18} color={colors.muted} />
                </Pressable>
              </Pressable>)}
          </GroupedSection> : <EmptyState sf="cube" icon="cube-outline" title="No Saved Spaces Yet" message="Scan a room with your iPhone camera, enter measurements, or open the Studio sample." />}
      </ScrollView>

      {/* New Space Sheet (Clean Minimal Native Page Sheet) */}
      <Modal visible={startModalOpen} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setStartModalOpen(false)}>
        <View style={[styles.sheetShell, {
        backgroundColor: colors.background,
        paddingTop: Platform.OS === 'ios' ? 10 : insets.top
      }]}>
          {Platform.OS === 'ios' && <View style={[styles.grabber, {
          backgroundColor: colors.fillStrong
        }]} />}

          <View style={[styles.sheetNav, {
          borderBottomColor: colors.line
        }]}>
            <View style={styles.sheetSide} />
            <Text style={[Type.headline, {
            color: colors.ink
          }]}>New Space</Text>
            <Pressable onPress={() => setStartModalOpen(false)} hitSlop={10} style={[styles.sheetSide, styles.sheetRight]}>
              <Text style={[Type.subhead, {
              color: colors.accent,
              fontWeight: '600'
            }]}>Cancel</Text>
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={[styles.sheetBody, {
          paddingBottom: Math.max(insets.bottom, 28)
        }]} showsVerticalScrollIndicator={false}>
            <GroupedSection header="Measure" separatorInset={36}>
              <ListRow sf="camera.viewfinder" icon="camera-outline" title="Scan a Room (Camera AR)" subtitle="Capture floor corners and ceiling height using ARKit and motion sensors." chevron onPress={() => {
              haptics.tap();
              handleOpenCameraScan();
            }} />
              <ListRow sf="ruler" icon="resize-outline" title="Enter Measurements" subtitle="Set width, length, L-shaped corners, doors, and windows by hand." chevron onPress={() => {
              haptics.tap();
              handleEnterMeasurements();
            }} />
            </GroupedSection>

            <GroupedSection header="Sample & Import" separatorInset={36}>
              <ListRow sf="cube.transparent" icon="cube-outline" title="Studio Sample Room" subtitle="Explore the 3D editor, finishes, furniture, and estimates right away." chevron onPress={() => {
              haptics.tap();
              handleTrySample();
            }} />
              <ListRow sf="doc" icon="document-outline" title="Import ScanSpace JSON" subtitle="Open a saved ScanSpace room or exported scan file." chevron onPress={() => {
              haptics.tap();
              void handleImportJson();
            }} />
            </GroupedSection>
          </ScrollView>
        </View>
      </Modal>
    </>;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1
  },
  content: {
    paddingHorizontal: Spacing.xl,
    paddingTop: Spacing.sm,
    paddingBottom: 60,
    gap: 24
  },
  intro: {
    gap: 8
  },
  eyebrow: {
    letterSpacing: 0.7,
    fontWeight: '600'
  },
  primaryBtn: {
    marginTop: 8,
    alignSelf: 'flex-start',
    height: 44,
    paddingHorizontal: 20,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7
  },
  primaryBtnText: {
    fontWeight: '600'
  },
  banner: {
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: Radii.field,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9
  },
  bannerText: {
    fontWeight: '500',
    flex: 1
  },
  quickRow: {
    flexDirection: 'row',
    gap: 12
  },
  quickCard: {
    flex: 1,
    padding: Spacing.lg,
    borderRadius: Radii.cardSm,
    borderCurve: 'continuous',
    gap: 14
  },
  quickCopy: {
    gap: 2
  },
  spaceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 13,
    gap: 12
  },
  spaceIcon: {
    width: 40,
    height: 40,
    borderRadius: 11,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center'
  },
  spaceCopy: {
    flex: 1,
    gap: 2
  },
  spaceName: {
    fontWeight: '600'
  },
  moreBtn: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center'
  },
  sheetShell: {
    flex: 1
  },
  grabber: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: Radii.pill,
    marginBottom: 6
  },
  sheetNav: {
    height: 48,
    paddingHorizontal: Spacing.xl,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  sheetSide: {
    width: 64
  },
  sheetRight: {
    alignItems: 'flex-end'
  },
  sheetBody: {
    padding: Spacing.xl,
    gap: 26
  }
});
