import React, { useEffect, useState } from 'react';
import { ActionSheetIOS, Alert, Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, Stack } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { HeaderActions } from '@/components/HeaderActions';
import { PageTitle } from '@/components/PageTitle';
import { ProductVisual } from '@/components/ProductVisual';
import { Button } from '@/components/ui/Button';
import { GroupedSection, ListRow } from '@/components/ui/Grouped';
import { Icon } from '@/components/ui/Icon';
import { Sheet } from '@/components/ui/Sheet';
import { Radii, Type } from '@/constants/theme';
import { splitName, STORE_PRODUCTS } from '@/data/catalog';
import { listLaptopRooms, openLaptopRoom } from '@/features/scanspace/core/laptopRooms';
import { exportJsonFile, formatBytes, parseImportedScanSpaceJson, sampleRoom, useScanSpaceStore } from '@/features/scanspace/store';
import { usePage } from '@/hooks/use-page';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { ask } from '@/lib/ask';
import { haptics } from '@/lib/haptics';
import { getNativeARCapabilities } from '@/modules/scanspace-arkit';

const ROOM = require('@/assets/store/scanspace-room-feature.webp');

function formatSavedDate(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString('en-PH', {
    timeZone: 'Asia/Manila',
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  }) : 'Saved';
}

export default function ScanSpaceHubScreen() {
  const { wide, page } = usePage();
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
  const wantedProductId = useScanSpaceStore(s => s.wantedProductId);
  const wantProduct = useScanSpaceStore(s => s.wantProduct);
  const wanted = STORE_PRODUCTS.find(p => p._id === wantedProductId);

  const [nativeArCaps] = useState(() => getNativeARCapabilities());
  const [startModalOpen, setStartModalOpen] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // (a browser has no list of choices to pop up, so it gets a small panel)
  const [menuFor, setMenuFor] = useState(null);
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

  async function confirmDeleteSpace(space) {
    if (!await ask({ title: 'Delete this room?', message: `“${space.name}” will be removed from this device.`, yes: 'Delete' })) return;
    haptics.warning();
    deleteSavedSpace(space.id);
  }

  function openSpaceActions(space) {
    haptics.tap();
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions({
        title: space.name,
        options: ['Open', 'Export file', 'Delete', 'Cancel'],
        destructiveButtonIndex: 2,
        cancelButtonIndex: 3
      }, index => {
        if (index === 0) handleOpenSaved(space);
        else if (index === 1) void handleExportSaved(space);
        else if (index === 2) void confirmDeleteSpace(space);
      });
      return;
    }
    if (Platform.OS === 'web') {
      setMenuFor(space);
      return;
    }
    Alert.alert(space.name, 'What would you like to do?', [{
      text: 'Open',
      onPress: () => handleOpenSaved(space)
    }, {
      text: 'Export file',
      onPress: () => void handleExportSaved(space)
    }, {
      text: 'Delete',
      style: 'destructive',
      onPress: () => void confirmDeleteSpace(space)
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

  const note = (text, ink, ground, onClose) => <View style={[styles.banner, { backgroundColor: ground }]}>
      <Text accessibilityRole="alert" style={[Type.subhead, styles.grow, { color: ink }]}>{text}</Text>
      <Pressable onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close">
        <Icon sf="xmark" ion="close" size={18} color={ink} />
      </Pressable>
    </View>;
  const isNew = savedSpaces.length === 0 && !draft;

  return <>
      {Platform.OS !== 'web' ? <Stack.Title large>ScanSpace</Stack.Title> : null}
      <HeaderActions title="ScanSpace" />

      <ScrollView style={{ backgroundColor: colors.background }} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={[styles.content, page]} showsVerticalScrollIndicator={false}>
        <PageTitle>ScanSpace</PageTitle>

        {wanted ? <View style={[styles.wanted, { backgroundColor: colors.accentSoft }]}>
            <View style={styles.wantedPicture}><ProductVisual product={wanted} icon={28} /></View>
            <View style={styles.spaceCopy}>
              <Text style={[Type.headline, { color: colors.ink }]} numberOfLines={2}>{splitName(wanted.name).title}</Text>
              <Text style={[Type.subhead, { color: colors.muted }]}>Open a room to see it there</Text>
            </View>
            <Pressable onPress={() => wantProduct(null)} hitSlop={4} accessibilityRole="button" accessibilityLabel="Open rooms without it" style={styles.more}>
              <Icon sf="xmark" ion="close" size={18} color={colors.ink} />
            </Pressable>
          </View> : null}

        <View style={[styles.start, wide && styles.startWide, { backgroundColor: colors.surface }]}>
          {isNew || wide ? <Image source={ROOM} accessibilityLabel="A living room with a sofa and a wooden floor" resizeMode="cover" style={wide ? styles.pictureWide : styles.picture} /> : null}
          <View style={[styles.startCopy, wide && styles.startCopyWide]}>
            <Text style={[Type.title2, { color: colors.ink }]}>See it in your own room first</Text>
            <Text style={[Type.body, { color: colors.muted }]}>Scan a room with your iPhone, try the shop’s paints and floors in it, and get the number of cans and boxes to buy</Text>
            <View style={styles.startButtons}>
              <Button title="New room" sf="plus" icon="add" onPress={() => setStartModalOpen(true)} style={styles.startButton} />
              <Button title="Try a sample" quiet onPress={handleTrySample} style={styles.startButton} />
            </View>
          </View>
        </View>

        {error ? note(error, colors.danger, colors.dangerSoft, () => setError('')) : null}
        {notice ? note(notice, colors.success, colors.successSoft, () => setNotice('')) : null}

        {latestScan || draft ? <GroupedSection header="Continue">
            {latestScan ? <ListRow sf="viewfinder" icon="scan-outline" title="Newest scan" subtitle={latestScan.room.name || 'Your room'} chevron onPress={() => {
              haptics.tap();
              handleViewLatestScan();
            }} /> : null}
            {draft ? <ListRow sf="cube" icon="cube-outline" title="Where you left off" subtitle={draft.name || 'Your room'} chevron onPress={() => {
              haptics.tap();
              handleContinueDraft();
            }} /> : null}
          </GroupedSection> : null}

        {savedSpaces.length > 0 ? <GroupedSection header="Your rooms" footer={`${savedSpaces.length} of 30, kept on this device`} separatorInset={72}>
            {savedSpaces.map(space => <View key={space.id} style={styles.space}>
                <Pressable onPress={() => {
              haptics.tap();
              handleOpenSaved(space);
            }} onLongPress={() => openSpaceActions(space)} accessibilityRole="button" style={({ pressed }) => [styles.spaceOpen, pressed && { opacity: 0.6 }]}>
                  <View style={[styles.spaceIcon, { backgroundColor: colors.fill }]}>
                    <Icon sf={space.kind === 'scan' ? 'viewfinder' : 'square.split.2x2'} ion={space.kind === 'scan' ? 'scan-outline' : 'grid-outline'} size={20} color={colors.ink} />
                  </View>
                  <View style={styles.spaceCopy}>
                    <Text style={[Type.headline, { color: colors.ink }]} numberOfLines={1}>{space.name}</Text>
                    <Text style={[Type.footnote, { color: colors.muted }]} numberOfLines={1}>
                      {space.floorArea ? `${space.floorArea.toFixed(1)} m², ${space.wallCount} walls` : 'Imported scan'}, {formatSavedDate(space.updatedAt)}, {formatBytes(space.byteSize)}
                    </Text>
                  </View>
                </Pressable>
                <Pressable onPress={() => openSpaceActions(space)} hitSlop={6} accessibilityRole="button" accessibilityLabel={`Options for ${space.name}`} style={styles.more}>
                  <Icon sf="ellipsis" ion="ellipsis-horizontal" size={20} color={colors.muted} />
                </Pressable>
              </View>)}
          </GroupedSection> : null}

        {laptopRooms.length > 0 ? <GroupedSection header="Laptop rooms" footer="The rooms of the laptop viewer, opened as the phone opens a cloud room">
            {laptopRooms.map(entry => <ListRow key={entry.key} sf="viewfinder" icon="scan-outline" title={entry.name} subtitle="Cloud scan, laptop files" chevron onPress={() => {
              haptics.tap();
              void handleOpenLaptopRoom(entry);
            }} />)}
          </GroupedSection> : null}
      </ScrollView>

      <Sheet visible={startModalOpen} title="New room" onClose={() => setStartModalOpen(false)}>
        <ScrollView contentContainerStyle={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 28) }]} showsVerticalScrollIndicator={false}>
          <GroupedSection>
            <ListRow sf="camera.viewfinder" icon="camera-outline" title="Scan with the camera" subtitle={nativeArCaps.roomPlanSupported ? 'This iPhone measures with LiDAR' : 'Walk around the room with your iPhone'} chevron onPress={() => {
              haptics.tap();
              handleOpenCameraScan();
            }} />
            <ListRow sf="ruler" icon="resize-outline" title="Type the measurements" subtitle="Width, length, corners, doors and windows" chevron onPress={() => {
              haptics.tap();
              handleEnterMeasurements();
            }} />
          </GroupedSection>
          <GroupedSection>
            <ListRow sf="cube.transparent" icon="cube-outline" title="Open the sample room" subtitle="Try finishes and furniture right away" chevron onPress={() => {
              haptics.tap();
              handleTrySample();
            }} />
            <ListRow sf="doc" icon="document-outline" title="Open a ScanSpace file" subtitle="A room you exported before (JSON)" chevron onPress={() => {
              haptics.tap();
              void handleImportJson();
            }} />
          </GroupedSection>
        </ScrollView>
      </Sheet>

      <Sheet visible={Boolean(menuFor)} title={menuFor?.name} onClose={() => setMenuFor(null)}>
        <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 28) }]}>
          <GroupedSection>
            {[['Open', 'cube-outline', handleOpenSaved], ['Export file', 'document-outline', handleExportSaved], ['Delete', 'trash-outline', confirmDeleteSpace]].map(([title, icon, act]) => <ListRow key={title} icon={icon} title={title} onPress={() => {
              setMenuFor(null);
              void act(menuFor);
            }} />)}
          </GroupedSection>
        </View>
      </Sheet>
    </>;
}

const styles = StyleSheet.create({
  content: { paddingTop: 8, paddingBottom: 60, gap: 28 },
  start: { borderRadius: Radii.panel, borderCurve: 'continuous', overflow: 'hidden' },
  startWide: { flexDirection: 'row' },
  picture: { width: '100%', height: 220 },
  pictureWide: { width: '52%', height: 360 },
  startCopy: { padding: 16, gap: 8 },
  startCopyWide: { flex: 1, padding: 32, justifyContent: 'center' },
  startButtons: { flexDirection: 'row', gap: 12, marginTop: 8 },
  startButton: { flex: 1, paddingHorizontal: 12 },
  wanted: { padding: 12, borderRadius: Radii.card, borderCurve: 'continuous', flexDirection: 'row', alignItems: 'center', gap: 16 },
  wantedPicture: { width: 64, height: 64, borderRadius: Radii.cardSm, borderCurve: 'continuous', overflow: 'hidden' },
  grow: { flex: 1 },
  banner: { minHeight: 52, paddingHorizontal: 16, paddingVertical: 12, borderRadius: Radii.cardSm, borderCurve: 'continuous', flexDirection: 'row', alignItems: 'center', gap: 12 },
  space: { flexDirection: 'row', alignItems: 'center', paddingRight: 8 },
  spaceOpen: { flex: 1, minHeight: 64, flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingVertical: 12, gap: 16 },
  spaceIcon: { width: 40, height: 40, borderRadius: Radii.cardSm, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center' },
  spaceCopy: { flex: 1, gap: 2 },
  more: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  sheet: { paddingHorizontal: 16, paddingTop: 8, gap: 16 }
});
