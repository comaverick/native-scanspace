import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BranchPickerModal } from '@/components/BranchPickerModal';
import { GlassSurface } from '@/components/ui/GlassSurface';
import { Radii, Spacing } from '@/constants/theme';
import { formatPrice, getBranchById, getBranchStock, STORE_PRODUCTS } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { PaintStrip, SurfaceTargets } from '@/features/scanspace/components/PaintStrip';
import { RoomViewport3D } from '@/features/scanspace/components/RoomViewport3D';
import { fetchNewerStage2, getScanCloudSyncState, pickUpFinishedCloudResult, subscribeScanCloudSync } from '@/features/scanspace/core/scanCloudSync';
import { clone, estimateRoom, material, placementValid, roomCenter, scannedPlacementValid, surfaceAreas } from '@/features/scanspace/core/domain';
import { paintFinishes } from '@/features/scanspace/core/finishCatalog';
import { productLook, productObject } from '@/features/scanspace/core/roomProducts';
import { carried, carryJoined, isMovedFromScan, slicesOf } from '@/features/scanspace/core/scanObjects';
import { isCabinetWall } from '@/features/scanspace/core/wallPaint';
import { exportJsonFile, sampleRoom, useScanSpaceStore } from '@/features/scanspace/store';
import { randomUuid } from '@/lib/crypto';
import { acceptScanSpaceCart, useReservationCart } from '@/store/cartStore';
import { computeReservedStockMap, useReservationsStore } from '@/store/reservationsStore';

/** Moves or turns one object; small scanned things that lay together (a barbell's plates) go along. */
function changeObject(room, id, change) {
  const target = room.placedProducts.find(o => o.id === id);
  if (!target) return;
  const before = { position: { ...target.position }, rotation: target.rotation };
  change(target);
  if (target.kind === 'scanned') carryJoined(room.placedProducts, target, before, room.floorPolygon);
}

const cloudPickupTried = new Set();
// How often an open room looks whether the cloud is done with its crisp furniture
const CRISP_LOOK_MS = 30000;

/** Puts what the cloud made since (fetchNewerStage2) into the open room, if it is still the same one. */
function takeNewer(rawCaptureUri, newer, tell) {
  const now = useScanSpaceStore.getState().room?.scanMesh;
  if (!newer || now?.rawCaptureUri !== rawCaptureUri) return;
  useScanSpaceStore.getState().applyEnhancedScanMesh(rawCaptureUri, { ...now, ...newer });
  if (newer.stage2Stamp || newer.flatSheetsUri || newer.wallOpenings) tell('This room is now the newest version.');
  else if (newer.crispUri) tell('The furniture is sharp now.');
}

export default function RoomEditorScreen() {
  const insets = useSafeAreaInsets();
  // Phone turned sideways: the design panel stands at the right instead of over the lower half, and everything keeps
  // clear of the notch at the sides
  const { width: winW, height: winH } = useWindowDimensions();
  const landscape = winW > winH;
  const {
    colors,
    isDark
  } = useShopTheme();
  const hudGlassTint = isDark ? 'rgba(18, 20, 26, 0.58)' : 'rgba(246, 246, 248, 0.76)';
  const room = useScanSpaceStore(s => s.room);
  const rawCaptureUri = room?.scanMesh?.rawCaptureUri;
  const cloudEnhanced = room?.scanMesh?.cloudEnhanced === true;
  const original = useScanSpaceStore(s => s.original);
  const history = useScanSpaceStore(s => s.history);
  const future = useScanSpaceStore(s => s.future);
  const selected = useScanSpaceStore(s => s.selected);
  const mode = useScanSpaceStore(s => s.mode);
  const before = useScanSpaceStore(s => s.before);
  const openRoom = useScanSpaceStore(s => s.openRoom);
  const edit = useScanSpaceStore(s => s.edit);
  const undo = useScanSpaceStore(s => s.undo);
  const redo = useScanSpaceStore(s => s.redo);
  const select = useScanSpaceStore(s => s.select);
  const setMode = useScanSpaceStore(s => s.setMode);
  const toggleBefore = useScanSpaceStore(s => s.toggleBefore);
  const resetDesign = useScanSpaceStore(s => s.resetDesign);
  const setReviewDraft = useScanSpaceStore(s => s.setReviewDraft);
  const saveCurrentRoomToDevice = useScanSpaceStore(s => s.saveCurrentRoomToDevice);
  const branchId = useReservationCart(s => s.branchId);
  const setBranchId = useReservationCart(s => s.setBranchId);
  const showCart = useReservationCart(s => s.show);
  const cartDraft = useReservationCart(s => s.draft);
  const reservations = useReservationsStore(s => s.records);
  const [tab, setTab] = useState('surfaces');
  const [sheetOpen, setSheetOpen] = useState(false);
  // The colour strip under the room: opened by tapping a wall or the floor, from the tabs, or by a product from the shop
  const [paintOpen, setPaintOpen] = useState(() => ['walls', 'floor'].includes(useScanSpaceStore.getState().selected));
  const [snap, setSnap] = useState(true);
  const [snapWall, setSnapWall] = useState(false);
  const [wantedNote] = useState(() => useScanSpaceStore.getState().wantedNote);
  const [notice, setNotice] = useState(wantedNote && !wantedNote.failed ? wantedNote.text : '');
  const [error, setError] = useState(wantedNote?.failed ? wantedNote.text : '');
  const [estimate, setEstimate] = useState(null);
  const [branchModalOpen, setBranchModalOpen] = useState(false);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  // Opened before the cloud was done with it: said until it is (the finished room then takes its place)
  const [unfinishedUri, setUnfinishedUri] = useState(() => getScanCloudSyncState().unfinishedUri);
  useEffect(() => subscribeScanCloudSync(next => setUnfinishedUri(next.unfinishedUri)), []);
  const [unfinishedRead, setUnfinishedRead] = useState(false);
  // The cloud is still learning its furniture from the photos
  const crispAwaited = room?.scanMesh?.crispAwaited === true;
  const [crispRead, setCrispRead] = useState(false);
  const unfinished = Boolean(rawCaptureUri) && unfinishedUri === rawCaptureUri && !unfinishedRead;
  const toast = error || notice || (unfinished ? 'Not finished yet: the cloud is still cleaning up this room. It gets better by itself in a few minutes. Keep the app open.'
    : crispAwaited && !crispRead ? 'The furniture gets sharper by itself in about 15 minutes. You can already use the room, or close the app.' : '');
  // A cloud result that finished while the app was closed is collected when the room opens
  useEffect(() => {
    const tried = `${rawCaptureUri}${cloudEnhanced ? '#newer' : ''}`;
    if (!rawCaptureUri || cloudPickupTried.has(tried)) return;
    cloudPickupTried.add(tried);
    const current = useScanSpaceStore.getState().room;
    if (cloudEnhanced) {
      // Worked on again in the cloud since: newer hole patches, pieces and crisp furniture
      void fetchNewerStage2(current, step => {
        if (useScanSpaceStore.getState().room?.scanMesh?.rawCaptureUri !== rawCaptureUri) return;
        if (step !== 'crisp') setNotice(step === 'found' ? 'Getting the newest version of this room. Stay here for a minute.' : 'The newest version did not arrive. Open the room again on Wi-Fi to retry.');
      }).then(newer => {
        cloudPickupTried.delete(tried); // (opening the room again looks again)
        takeNewer(rawCaptureUri, newer, setNotice);
      });
      return;
    }
    void pickUpFinishedCloudResult(current, enhanced => {
      useScanSpaceStore.getState().applyEnhancedScanMesh(rawCaptureUri, enhanced);
    });
  }, [rawCaptureUri, cloudEnhanced]);
  // The furniture of a new scan gets its sharp look some 12 minutes after the room: looked for while the room is open
  useEffect(() => {
    if (!rawCaptureUri || !crispAwaited) return undefined;
    let busy = false;
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      void fetchNewerStage2(useScanSpaceStore.getState().room).then(newer => {
        busy = false;
        takeNewer(rawCaptureUri, newer, setNotice);
      });
    }, CRISP_LOOK_MS);
    return () => clearInterval(timer);
  }, [rawCaptureUri, crispAwaited]);
  const reservedMap = useMemo(() => computeReservedStockMap(reservations), [reservations]);
  const scanCatalog = useMemo(() => STORE_PRODUCTS.filter(p => p.scanSpace?.enabled), []);
  const activeRoom = room || sampleRoom();
  const shownRoom = before && original ? original : activeRoom;
  const areas = useMemo(() => surfaceAreas(activeRoom), [activeRoom]);
  const selectedWall = activeRoom.walls.find(w => w.id === selected);
  const selectedObject = activeRoom.placedProducts.find(o => o.id === selected);
  // What is painted: the floor, all walls at once, or the wall that was tapped
  const target = selected === 'floor' ? 'floor' : selected === 'walls' ? 'walls' : selectedWall ? 'wall' : '';
  const activeSurface = target === 'floor' ? activeRoom.floorMaterial : target === 'walls' ? activeRoom.walls[0]?.material : selectedWall?.material;
  const sameLook = (a, b) => Boolean(a && b) && a.color.toLowerCase() === b.color.toLowerCase() && a.kind === b.kind && (a.rotation || 0) === (b.rotation || 0) && (a.productId || '') === (b.productId || '');
  const cabinetWalls = useMemo(() => activeRoom.walls.filter((_, i) => isCabinetWall(activeRoom.floorPolygon, activeRoom.ceilingHeight, activeRoom.scanMesh?.wallOpenings, i)).map(w => w.id), [activeRoom]);
  const cabinetWall = Boolean(selectedWall) && cabinetWalls.includes(selectedWall.id);
  const hasCabinetWall = cabinetWalls.length > 0;
  const cabinetToldRef = useRef(false);
  const wallsAlike = target !== 'walls' || activeRoom.walls.every(w => sameLook(w.material, activeSurface) && !w.scannedMaterial === !activeRoom.walls[0].scannedMaterial);
  // (what has a new look keeps its scanned one beside it)
  const surfaceChanged = target === 'floor' ? Boolean(activeRoom.scannedFloorMaterial) : activeRoom.walls.some(w => (target === 'walls' || w.id === selected) && w.scannedMaterial);
  const selectedBranch = getBranchById(branchId);
  const cartCount = cartDraft?.items?.reduce((sum, i) => sum + Number(i.quantity || 0), 0) || 0;
  useEffect(() => {
    if (!room) {
      openRoom(sampleRoom(), null);
    }
  }, [room, openRoom]);
  function safeEdit(fn) {
    try {
      edit(fn);
      setError('');
      setEstimate(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Change could not apply.');
    }
  }
  // Changes the look of what is chosen: `change(owner, key of its look, key of its look as it was scanned)`
  function changeSurface(change) {
    if (!target) return;
    if (Platform.OS !== 'web') void Haptics.selectionAsync();
    safeEdit(r => {
      if (target === 'floor') change(r, 'floorMaterial', 'scannedFloorMaterial');
      else for (const w of r.walls) if (target === 'walls' || w.id === selected) change(w, 'material', 'scannedMaterial');
    });
  }
  function chooseMaterial(values) {
    changeSurface((owner, look, scanned) => {
      // (a finish it already has is no new look; a colour is, even the one the app takes an unpainted wall to have)
      if (!values.color && Object.keys(values).every(k => owner[look][k] === values[k])) return;
      owner[scanned] ||= owner[look];
      owner[look] = material({ ...owner[look], ...values });
    });
    if (target === 'walls' && values.color && hasCabinetWall && !cabinetToldRef.current) {
      cabinetToldRef.current = true;
      setNotice('Built-in cabinets keep their look. Turn to another wall to see the colour.');
    }
  }
  function restoreSurface() {
    changeSurface((owner, look, scanned) => {
      if (!owner[scanned]) return;
      owner[look] = owner[scanned];
      delete owner[scanned];
    });
  }
  function chooseTarget(id) {
    select(id === 'wall' ? selectedWall?.id || null : id);
  }
  function applyProduct(product) {
    const m = product.scanSpace;
    if (!m) return;
    if (m.materialType === 'object') {
      addObject(product);
      return;
    }
    chooseMaterial(productLook(product));
    setNotice(`Applied ${product.name}.`);
  }
  function addObject(product) {
    let item;
    try {
      item = productObject(product, activeRoom);
    } catch (err) {
      setError(err.message);
      return;
    }
    safeEdit(r => {
      r.placedProducts.push(item);
    });
    select(item.id);
    setMode('top');
    setNotice(`Placed ${product.name}. Drag on Top-Down plan to move.`);
  }
  // The viewer cut the cloud mesh into pieces; add them once per mesh, so a removed piece stays removed
  function handleScannedObjects(objects, source) {
    if (before || !activeRoom || activeRoom.scannedObjectsSource === source) return;
    // The photo outlines come a minute or so after the mesh: they recut its pieces only while nobody has touched them
    const previous = activeRoom.scannedObjectsSource;
    if (previous && source === `${previous}#photo`) {
      const scanned = activeRoom.placedProducts.filter(o => o.kind === 'scanned');
      if (scanned.length !== activeRoom.scannedObjectsCount || scanned.some(isMovedFromScan)) return;
    }
    try {
      edit(r => {
        const others = r.placedProducts.filter(o => o.kind !== 'scanned');
        const room = Math.max(0, 80 - others.length);
        // Cut again for a newer cloud result: a piece found in the same place stays where it was moved to
        // (a newer mesh numbers its pieces anew: found by where it stood and its size)
        const earlier = r.placedProducts.filter(o => o.kind === 'scanned' && o.scanOrigin && isMovedFromScan(o));
        const alike = (a, b) => Math.abs(a - b) <= Math.max(0.15, 0.25 * Math.max(a, b));
        const kept = objects.map(o => {
          const at = o.scanOrigin && earlier.findIndex(e => Math.hypot(e.scanOrigin.x - o.scanOrigin.x, e.scanOrigin.z - o.scanOrigin.z) <= 0.2
            && alike(e.dimensions.width, o.dimensions.width) && alike(e.dimensions.depth, o.dimensions.depth) && alike(e.dimensions.height, o.dimensions.height));
          if (!(at >= 0)) return o;
          const [old] = earlier.splice(at, 1);
          return { ...o, position: { ...o.position, x: old.position.x, z: old.position.z }, rotation: old.rotation };
        });
        // a piece in storage stays there: found again in the new cut, it takes the new cut's numbers but stays away
        const stored = (r.storedProducts || []).filter(o => o.kind === 'scanned' && o.scanOrigin);
        const away = [];
        const fitting = kept.filter(o => scannedPlacementValid(o, r.floorPolygon) && o.dimensions.height <= r.ceilingHeight).filter(o => {
          const at = o.scanOrigin ? stored.findIndex(e => e.scanSourceId === o.scanSourceId || (Math.hypot(e.scanOrigin.x - o.scanOrigin.x, e.scanOrigin.z - o.scanOrigin.z) <= 0.2
            && alike(e.dimensions.width, o.dimensions.width) && alike(e.dimensions.depth, o.dimensions.depth) && alike(e.dimensions.height, o.dimensions.height))) : -1;
          if (at < 0) return true;
          const [old] = stored.splice(at, 1);
          away.push({ ...o, id: old.id, name: old.name, position: { ...o.position, x: old.position.x, z: old.position.z }, rotation: old.rotation });
          return false;
        });
        if (away.length) r.storedProducts = [...(r.storedProducts || []).filter(o => !away.some(a => a.id === o.id)), ...away];
        r.placedProducts = [...others, ...fitting.slice(0, room)];
        r.scannedObjectsSource = source;
        r.scannedObjectsCount = Math.min(fitting.length, room);
      });
    } catch {
      // Leave the room as it was; the scan still shows as one piece
    }
  }
  // Storage: a piece put away leaves the room (its spot is filled as when it is moved) and waits in the list below
  // the objects until it is placed again: where it last stood if that is free, else in the middle of the room
  function putAway(id) {
    safeEdit(r => {
      const item = r.placedProducts.find(o => o.id === id);
      if (!item) return;
      const gone = [item, ...slicesOf(item, r.placedProducts)];
      r.placedProducts = r.placedProducts.filter(o => !gone.includes(o));
      r.storedProducts = [...(r.storedProducts || []), ...gone];
    });
    select('floor');
    setNotice('Put away in storage. Place it again from Storage.');
  }
  function placeFromStorage(id) {
    safeEdit(r => {
      const item = (r.storedProducts || []).find(o => o.id === id);
      if (!item) return;
      const fits = o => (o.kind === 'scanned' ? scannedPlacementValid(o, r.floorPolygon) : placementValid(o, r.floorPolygon));
      const placed = clone(item);
      if (!fits(placed)) {
        const c = roomCenter(r);
        placed.position = { ...placed.position, x: c.x, z: c.z };
      }
      const slices = slicesOf(item, r.storedProducts);
      r.storedProducts = r.storedProducts.filter(o => o !== item && !slices.includes(o));
      r.placedProducts = [...r.placedProducts, placed, ...slices.map(o => {
        const { rotation, ...at } = carried(o, item, placed);
        return { ...clone(o), position: { ...o.position, ...at }, rotation };
      })];
    });
    select(id);
  }
  function handleMoveObject(id, position, rotation) {
    safeEdit(r => {
      changeObject(r, id, target => {
        target.position = position;
        // it stays where it was let go (the 3D view already stopped it at the walls), turned as it was turned
        if (rotation !== undefined) target.rotation = rotation;
      });
    });
  }
  function handleResetPieces() {
    safeEdit(r => {
      for (const o of r.placedProducts) {
        if (o.kind !== 'scanned' || !o.scanOrigin) continue;
        o.position = { ...o.position, x: o.scanOrigin.x, z: o.scanOrigin.z };
        o.rotation = o.scanOrigin.rotation;
      }
    });
    setNotice('Scanned pieces put back where they were scanned.');
  }
  function handleCalculate(addToCart = false) {
    setError('');
    setNotice('');
    if (!selectedBranch) {
      setError('Choose a pickup branch to calculate stock & pricing.');
      return;
    }
    try {
      const result = estimateRoom(activeRoom, STORE_PRODUCTS, productId => {
        const prod = STORE_PRODUCTS.find(p => p._id === productId);
        return prod ? getBranchStock(prod, selectedBranch._id, reservedMap) : 0;
      });
      setEstimate(result);
      if (addToCart) {
        const msg = acceptScanSpaceCart({
          canAdd: result.canAdd,
          branch: selectedBranch,
          items: result.items
        });
        if (Platform.OS !== 'web') {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        }
        setNotice(msg);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Material estimate could not run.');
    }
  }
  async function handleExportRoom() {
    setError('');
    try {
      const slug = activeRoom.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      await exportJsonFile(`scanspace-${slug || 'room'}.json`, JSON.stringify(activeRoom, null, 2));
      setNotice('Room exported as JSON.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed.');
    }
  }
  function handleSaveModalSubmit() {
    const saved = saveCurrentRoomToDevice(saveName || activeRoom.name);
    setSaveModalOpen(false);
    if (saved) {
      if (Platform.OS !== 'web') {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
      setNotice(`Saved “${saved.name}” on this iPhone.`);
    }
  }
  const modeBadgeLabel = activeRoom.scanMetadata.mode === 'lidar' ? 'iPhone LiDAR' : activeRoom.scanMetadata.mode === 'iphone-ar' ? 'iPhone AR Scan' : activeRoom.scanMetadata.mode === 'sample' ? 'Sample room' : 'Measured room';
  const surfaceName = target === 'floor' ? 'Floor' : target === 'wall' ? 'This wall' : 'All walls';
  const sheetTitle = tab === 'surfaces' ? surfaceName : tab === 'objects' ? selectedObject ? `Objects · ${selectedObject.name}` : 'Objects' : tab === 'measure' ? 'Room' : 'Estimate';
  const safeTop = Math.max(insets.top, 8);
  const safeBottom = Math.max(insets.bottom, 10);
  // Phone on its side: the room fills the screen, the controls keep clear of the notch
  const sideLeft = landscape ? Math.max(insets.left, 12) : 12;
  const sideRight = landscape ? Math.max(insets.right, 12) : 12;
  const showPaint = paintOpen && !before && !sheetOpen && !selectedObject;
  // A chosen piece, shown as a small bar above the tabs instead of opening the design panel over the room
  const showSelectionBar = Boolean(selectedObject) && !before && !sheetOpen;
  // What the viewer's own controls keep free at the bottom (on its side the strip stands between them)
  const bottomTaken = landscape ? safeBottom - 6 : showPaint ? safeBottom + 128 : safeBottom + 74 + (showSelectionBar ? 58 : 0);
  const openTab = id => {
    if (id === 'surfaces') {
      if (showPaint) {
        setPaintOpen(false);
        select(null);
        return;
      }
      if (before) toggleBefore();
      if (!target) select('walls');
      setSheetOpen(false);
      setPaintOpen(true);
    } else if (sheetOpen && tab === id) {
      setSheetOpen(false);
    } else {
      setTab(id);
      setSheetOpen(true);
    }
  };
  const openSave = () => {
    setSaveName(activeRoom.name);
    setSaveModalOpen(true);
  };
  const turnSelected = step => safeEdit(r => {
    changeObject(r, selectedObject.id, target => {
      target.rotation += step;
    });
  });
  const backButton = <GlassSurface interactive tintColor={hudGlassTint} style={styles.floatingBackPill}>
      <Pressable onPress={() => router.back()} accessibilityLabel="Back to spaces" style={styles.fillCenterBtn}>
        <Ionicons name="arrow-back" size={19} color={colors.ink} />
      </Pressable>
    </GlassSurface>;
  const undoRedoButtons = <>
      <Pressable hitSlop={6} disabled={!history.length} onPress={undo} accessibilityLabel="Undo" style={[styles.headerActionBtn, {
      opacity: history.length ? 1 : 0.4
    }]}>
        <Ionicons name="arrow-undo" size={16} color={colors.ink} />
      </Pressable>
      <Pressable hitSlop={6} disabled={!future.length} onPress={redo} accessibilityLabel="Redo" style={[styles.headerActionBtn, {
      opacity: future.length ? 1 : 0.4
    }]}>
        <Ionicons name="arrow-redo" size={16} color={colors.ink} />
      </Pressable>
    </>;
  const undoRedo = <GlassSurface tintColor={hudGlassTint} style={styles.floatingActionsPill}>{undoRedoButtons}</GlassSurface>;
  const tabs = <GlassSurface interactive tintColor={hudGlassTint} style={landscape ? styles.tabsInRow : styles.floatingNavBar}>
      {[['surfaces', 'format-paint', landscape ? 'Paint' : 'Walls & floor'], ['objects', 'cube-outline', 'Objects'], ['measure', 'ruler', 'Room'], ['estimate', 'calculator-variant-outline', 'Estimate']].map(([id, iconName, label]) => {
      const active = id === 'surfaces' ? showPaint || (sheetOpen && tab === id) : sheetOpen && tab === id;
      const tint = active ? colors.link : colors.ink;
      return <Pressable key={id} onPress={() => openTab(id)} accessibilityLabel={id === 'surfaces' ? 'Walls and floor' : label} style={[landscape ? styles.tabInRow : styles.floatingTabBtn, active && {
        backgroundColor: colors.accentSoft
      }]}>
            <MaterialCommunityIcons name={iconName} size={landscape ? 17 : 19} color={tint} />
            {(!landscape || winW - sideLeft - sideRight > 690) && <Text numberOfLines={1} style={[styles.toolTabLabel, landscape && { fontSize: 12 }, {
          color: tint
        }]}>
                {label}
              </Text>}
          </Pressable>;
    })}
    </GlassSurface>;
  return <View style={[styles.screen, {
    backgroundColor: colors.background
  }]}>
      {/* Full-Bleed Edge-to-Edge Interactive 3D Stage */}
      <View style={styles.stageWrap}>
        <RoomViewport3D fullScreen topOffset={landscape ? safeTop : safeTop + 52} bottomOffset={bottomTaken} sideLeft={sideLeft} sideRight={sideRight} controlsHidden={sheetOpen} room={shownRoom} mode={mode} selected={before ? null : selected} before={before} snap={snap} snapWall={snapWall} onSelect={id => {
        // (a wall or the floor opens the colours under the room; a piece shows its small bar; the design panel never
        // opens by itself over a drag)
        const isPiece = activeRoom.placedProducts.some(o => o.id === id);
        // (the room as it was takes no changes: a tap on a wall or the floor goes back to the design)
        if (before && isPiece) return;
        if (before) toggleBefore();
        select(id);
        if (sheetOpen) setTab(isPiece ? 'objects' : 'surfaces');
        if (id) setPaintOpen(!isPiece);
      }} onModeChange={setMode} onToggleBefore={toggleBefore} onMoveObject={handleMoveObject} onResetPieces={handleResetPieces} onScannedObjects={handleScannedObjects} onProblem={setError} wideRow={landscape ? { left: backButton, middle: tabs, right: undoRedo } : null} menuItems={landscape ? [['Save room', 'bookmark-outline', openSave], ['Reservation cart', 'cart-outline', showCart]] : null} />

        {/* Floating iOS Glass Top Bar */}
        {!landscape && <View style={[styles.floatingHeader, {
        top: safeTop
      }]}>
          {backButton}

          <GlassSurface tintColor={hudGlassTint} style={styles.floatingTitlePill}>
            <Text style={[styles.roomTitle, {
            color: colors.ink
          }]} numberOfLines={1}>
              {activeRoom.name}
            </Text>
            <Text style={[styles.roomSub, {
            color: colors.muted
          }]} numberOfLines={1}>
              {areas.floor.toFixed(1)} m² · {modeBadgeLabel}
            </Text>
          </GlassSurface>

          <GlassSurface tintColor={hudGlassTint} style={styles.floatingActionsPill}>
            {undoRedoButtons}
            <Pressable onPress={openSave} accessibilityLabel="Save room" style={[styles.savePill, {
            backgroundColor: colors.accent
          }]}>
              <Ionicons name="bookmark-outline" size={14} color={colors.onAccent} />
              <Text style={[styles.savePillText, {
              color: colors.onAccent
            }]}>
                Save
              </Text>
            </Pressable>
            <Pressable hitSlop={6} onPress={showCart} accessibilityLabel="Open reservation cart" style={styles.headerActionBtn}>
              <Ionicons name="cart-outline" size={17} color={colors.ink} />
              {cartCount > 0 && <View style={[styles.badge, {
              backgroundColor: colors.accent
            }]}>
                  <Text style={[styles.badgeText, {
                color: colors.onAccent
              }]}>
                    {cartCount}
                  </Text>
                </View>}
            </Pressable>
          </GlassSurface>
        </View>}

        {/* Floating Feedback Toast when Designer Card is collapsed */}
        {!sheetOpen && Boolean(toast) && <View pointerEvents="box-none" style={[styles.floatingToast, {
        top: safeTop + (landscape ? 48 : 98),
        backgroundColor: colors.background
      }, landscape && {
        left: Math.max(sideLeft, (winW - 440) / 2),
        right: Math.max(sideRight, (winW - 440) / 2)
      }]}>
            <View style={[styles.banner, {
          backgroundColor: error ? colors.dangerSoft : colors.successSoft,
          borderColor: error ? colors.danger : colors.success
        }]}>
              <Text style={[styles.bannerText, {
            color: error ? colors.danger : colors.success
          }]}>
                {toast}
              </Text>
              <Pressable onPress={() => {
            if (!error && !notice) (unfinished ? setUnfinishedRead : setCrispRead)(true);
            setNotice('');
            setError('');
          }} hitSlop={8}>
                <Ionicons name="close" size={16} color={error ? colors.danger : colors.success} />
              </Pressable>
            </View>
          </View>}

        {/* The chosen piece: a small bar above the tabs (turn it, open its settings, let go of it) */}
        {showSelectionBar && <View pointerEvents="box-none" style={[styles.selectionWrap, {
        bottom: landscape ? safeBottom : safeBottom + 70
      }, landscape && {
        left: sideLeft + 112,
        right: sideRight + 112
      }]}>
            <GlassSurface interactive tintColor={hudGlassTint} style={styles.selectionBar}>
              <Text style={[styles.selectionName, {
            color: colors.ink
          }]} numberOfLines={1}>
                {selectedObject.name}
              </Text>
              <>
                  <Pressable hitSlop={4} onPress={() => turnSelected(-Math.PI / 12)} accessibilityLabel="Turn left" style={styles.selectionBtn}>
                    <Ionicons name="refresh-outline" size={18} color={colors.ink} />
                  </Pressable>
                  <Pressable hitSlop={4} onPress={() => turnSelected(Math.PI / 12)} accessibilityLabel="Turn right" style={styles.selectionBtn}>
                    <Ionicons name="reload-outline" size={18} color={colors.ink} />
                  </Pressable>
                </>
              <Pressable hitSlop={4} onPress={() => {
            setTab('objects');
            setSheetOpen(true);
          }} accessibilityLabel="Piece settings" style={[styles.selectionEdit, {
            backgroundColor: colors.accentSoft
          }]}>
                <Text style={[styles.selectionEditText, {
              color: colors.link
            }]}>
                  Edit
                </Text>
              </Pressable>
              <Pressable hitSlop={4} onPress={() => select(null)} accessibilityLabel="Deselect" style={styles.selectionBtn}>
                <Ionicons name="close" size={19} color={colors.ink} />
              </Pressable>
            </GlassSurface>
          </View>}

        {/* Floating iOS Rounded Designer Card */}
        {sheetOpen && <View style={[styles.floatingSheetShadow, landscape ? {
        top: safeTop + 48,
        bottom: safeBottom,
        right: sideRight,
        width: Math.min(340, (winW - sideLeft - sideRight) * 0.44)
      } : {
        bottom: safeBottom + 72,
        left: 12,
        right: 12,
        height: '50%',
        maxHeight: 410
      }]}>
            <View style={[styles.floatingSheetCard, {
          backgroundColor: colors.background,
          borderColor: colors.glassBorder || colors.line
        }]}>
              <View style={[styles.sheetHandleWrap, {
            borderBottomColor: colors.line
          }]}>
                <View style={[styles.sheetGrabber, {
              backgroundColor: colors.line
            }]} />
                <View style={styles.sheetHeaderRow}>
                  <Text style={[styles.sheetTitle, {
                color: colors.ink
              }]} numberOfLines={1}>
                    {sheetTitle}
                  </Text>
                  <Pressable onPress={() => setSheetOpen(false)} accessibilityLabel="Collapse designer" style={[styles.sheetCloseBtn, {
                backgroundColor: colors.surface
              }]}>
                    <Ionicons name="chevron-down" size={16} color={colors.ink} />
                    <Text style={[styles.sheetCloseText, {
                  color: colors.ink
                }]}>
                      Done
                    </Text>
                  </Pressable>
                </View>
              </View>

              <ScrollView style={styles.panel} contentContainerStyle={styles.panelContent} showsVerticalScrollIndicator={false}>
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

        {/* SURFACES TAB */}
        {tab === 'surfaces' && <View style={styles.tabBody}>
            <SurfaceTargets target={target} onTarget={id => (id === 'wall' && !selectedWall ? setSheetOpen(false) || select(null) : chooseTarget(id))} />

            {activeSurface && <>
                {selected !== 'floor' && <View style={styles.floorRow}>
                    <Text style={[styles.inlineLabel, {
                color: colors.muted
              }]}>
                      Finish:
                    </Text>
                    {paintFinishes.map(finish => {
                const activeFinish = (activeSurface.paintFinish || 'Matte') === finish;
                return <Pressable key={finish} onPress={() => chooseMaterial({
                  paintFinish: finish
                })} style={[styles.smallChip, {
                  backgroundColor: activeFinish ? colors.ink : colors.surface
                }]}>
                          <Text style={[styles.smallChipText, {
                    color: activeFinish ? colors.background : colors.ink
                  }]}>
                            {finish}
                          </Text>
                        </Pressable>;
              })}
                  </View>}

                {selected === 'floor' && <View style={styles.floorOptions}>
                    <View style={styles.floorRow}>
                      {['wood', 'tile', 'vinyl'].map(kind => <Pressable key={kind} onPress={() => chooseMaterial({
                kind,
                productId: '',
                textureUrl: ''
              })} style={[styles.smallChip, {
                backgroundColor: activeSurface.kind === kind ? colors.ink : colors.surface
              }]}>
                          <Text style={[styles.smallChipText, {
                  color: activeSurface.kind === kind ? colors.background : colors.ink
                }]}>
                            {kind[0].toUpperCase() + kind.slice(1)}
                          </Text>
                        </Pressable>)}
                    </View>

                    <View style={styles.floorRow}>
                      <Text style={[styles.inlineLabel, {
                color: colors.muted
              }]}>
                        Direction:
                      </Text>
                      {[0, 45, 90, 135].map(deg => <Pressable key={deg} onPress={() => chooseMaterial({
                rotation: deg
              })} style={[styles.smallChip, {
                backgroundColor: activeSurface.rotation === deg ? colors.accentSoft : colors.surface,
                borderColor: activeSurface.rotation === deg ? colors.accent : 'transparent',
                borderWidth: 1
              }]}>
                          <Text style={[styles.smallChipText, {
                  color: activeSurface.rotation === deg ? colors.link : colors.ink
                }]}>
                            {deg}°
                          </Text>
                        </Pressable>)}
                    </View>
                  </View>}

                <Text style={[styles.subTitle, {
            color: colors.ink
          }]}>
                  {target === 'floor' ? 'Floors in the store' : 'Paints in the store'}
                </Text>
                <Text style={[styles.panelHint, {
            color: colors.muted
          }]}>
                  The one you pick is counted in your estimate.
                </Text>

                <View style={styles.catalogList}>
                  {scanCatalog.filter(p => selected === 'floor' ? ['wood', 'tile', 'vinyl'].includes(p.scanSpace?.materialType || '') : p.scanSpace?.materialType === 'paint').map(p => {
              const isChosen = activeSurface.productId === p._id;
              return <Pressable key={p._id} onPress={() => applyProduct(p)} style={[styles.catalogRow, {
                backgroundColor: isChosen ? colors.accentSoft : colors.surface,
                borderColor: isChosen ? colors.accent : 'transparent'
              }]}>
                          <View style={[styles.catSwatch, {
                  backgroundColor: p.scanSpace?.color || '#e5e0d7'
                }]} />
                          <View style={{
                  flex: 1,
                  gap: 2
                }}>
                            <Text style={[styles.catName, {
                    color: colors.ink
                  }]} numberOfLines={1}>
                              {p.name}
                            </Text>
                            <Text style={[styles.catPrice, {
                    color: colors.muted
                  }]}>
                              {formatPrice(p.sellingPrice)} / {p.unit}
                            </Text>
                          </View>
                          <Ionicons name={isChosen ? 'checkmark-circle' : 'add-circle-outline'} size={20} color={isChosen ? colors.link : colors.muted} />
                        </Pressable>;
            })}
                </View>
              </>}
          </View>}

        {/* OBJECTS TAB */}
        {tab === 'objects' && <View style={styles.tabBody}>
            <Text style={[styles.panelTitle, {
          color: colors.ink
        }]}>
              Find its place.
            </Text>
            <Text style={[styles.panelHint, {
          color: colors.muted
        }]}>
              Drag a piece in Top down, or tap Move at the top right to drag it in any
              view. Or fine-tune it below.
            </Text>

            <View style={styles.toggleRow}>
              <Pressable onPress={() => setSnap(v => !v)} style={[styles.toggleChip, {
            backgroundColor: snap ? colors.accentSoft : colors.surface,
            borderColor: snap ? colors.accent : colors.line
          }]}>
                <Ionicons name={snap ? 'checkbox' : 'square-outline'} size={16} color={snap ? colors.link : colors.muted} />
                <Text style={[styles.toggleText, {
              color: colors.ink
            }]}>
                  Snap 10 cm grid
                </Text>
              </Pressable>

              <Pressable onPress={() => setSnapWall(v => !v)} style={[styles.toggleChip, {
            backgroundColor: snapWall ? colors.accentSoft : colors.surface,
            borderColor: snapWall ? colors.accent : colors.line
          }]}>
                <Ionicons name={snapWall ? 'checkbox' : 'square-outline'} size={16} color={snapWall ? colors.link : colors.muted} />
                <Text style={[styles.toggleText, {
              color: colors.ink
            }]}>
                  Snap near walls
                </Text>
              </Pressable>
            </View>

            {activeRoom.placedProducts.length > 0 && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.pillsRow}>
                {activeRoom.placedProducts.map(o => {
            const active = selected === o.id;
            return <Pressable key={o.id} onPress={() => select(o.id)} style={[styles.selectPill, {
              backgroundColor: active ? colors.ink : colors.surface
            }]}>
                      <Text style={[styles.selectPillText, {
                color: active ? colors.background : colors.ink
              }]}>
                        {o.name}
                      </Text>
                    </Pressable>;
          })}
              </ScrollView>}

            {selectedObject && <View style={[styles.objectCard, {
          backgroundColor: colors.surface,
          borderColor: colors.line
        }]}>
                <Text style={[styles.objName, {
            color: colors.ink
          }]}>
                  {selectedObject.name}
                </Text>
                <Text style={[styles.panelHint, {
            color: colors.muted
          }]}>
                  {selectedObject.dimensions.width.toFixed(2)} ×{' '}
                  {selectedObject.dimensions.depth.toFixed(2)} ×{' '}
                  {selectedObject.dimensions.height.toFixed(2)} m
                </Text>

                {/* Position X/Z/Rotation Steppers */}
                <View style={styles.stepperGrid}>
                  {[['X', 'x', 0.1], ['Z', 'z', 0.1]].map(([label, axis, delta]) => <View key={axis} style={styles.stepperCell}>
                      <Text style={[styles.stepperLabel, {
                color: colors.muted
              }]}>
                        {label}: {selectedObject.position[axis].toFixed(2)} m
                      </Text>
                      <View style={styles.stepperBtns}>
                        <Pressable onPress={() => safeEdit(r => {
                  changeObject(r, selectedObject.id, target => {
                    target.position[axis] = Math.round((target.position[axis] - delta) * 100) / 100;
                  });
                })} style={[styles.miniStep, {
                  backgroundColor: colors.background
                }]}>
                          <Ionicons name="remove" size={16} color={colors.ink} />
                        </Pressable>
                        <Pressable onPress={() => safeEdit(r => {
                  changeObject(r, selectedObject.id, target => {
                    target.position[axis] = Math.round((target.position[axis] + delta) * 100) / 100;
                  });
                })} style={[styles.miniStep, {
                  backgroundColor: colors.background
                }]}>
                          <Ionicons name="add" size={16} color={colors.ink} />
                        </Pressable>
                      </View>
                    </View>)}

                  <View style={styles.stepperCell}>
                    <Text style={[styles.stepperLabel, {
                color: colors.muted
              }]}>
                      Rotate:{' '}
                      {Math.round(selectedObject.rotation * 180 / Math.PI)}°
                    </Text>
                    <View style={styles.stepperBtns}>
                      <Pressable onPress={() => safeEdit(r => {
                  changeObject(r, selectedObject.id, target => {
                    target.rotation -= Math.PI / 12;
                  });
                })} style={[styles.miniStep, {
                  backgroundColor: colors.background
                }]}>
                        <Ionicons name="refresh-outline" size={15} color={colors.ink} />
                      </Pressable>
                      <Pressable onPress={() => safeEdit(r => {
                  changeObject(r, selectedObject.id, target => {
                    target.rotation += Math.PI / 12;
                  });
                })} style={[styles.miniStep, {
                  backgroundColor: colors.background
                }]}>
                        <Ionicons name="reload-outline" size={15} color={colors.ink} />
                      </Pressable>
                    </View>
                  </View>
                </View>

                <View style={styles.objActions}>
                  <Pressable onPress={() => safeEdit(r => {
              const copy = clone(selectedObject);
              copy.id = randomUuid();
              copy.position.x += 0.2;
              copy.position.z += 0.2;
              r.placedProducts.push(copy);
            })} style={[styles.smallActionBtn, {
              borderColor: colors.line
            }]}>
                    <Ionicons name="copy-outline" size={15} color={colors.ink} />
                    <Text style={[styles.smallActionText, {
                color: colors.ink
              }]}>
                      Duplicate
                    </Text>
                  </Pressable>
                  <Pressable onPress={() => putAway(selectedObject.id)} style={[styles.smallActionBtn, {
              borderColor: colors.line
            }]}>
                    <Ionicons name="archive-outline" size={15} color={colors.ink} />
                    <Text style={[styles.smallActionText, {
                color: colors.ink
              }]}>
                      Put away
                    </Text>
                  </Pressable>
                  <Pressable onPress={() => {
              safeEdit(r => {
                const gone = [selectedObject, ...slicesOf(selectedObject, r.placedProducts)].map(o => o.id);
                r.placedProducts = r.placedProducts.filter(o => !gone.includes(o.id));
              });
              select('floor');
            }} style={[styles.smallActionBtn, {
              borderColor: colors.danger,
              backgroundColor: colors.dangerSoft
            }]}>
                    <Ionicons name="trash-outline" size={15} color={colors.danger} />
                    <Text style={[styles.smallActionText, {
                color: colors.danger
              }]}>
                      Delete
                    </Text>
                  </Pressable>
                </View>
              </View>}

            {(activeRoom.storedProducts || []).length > 0 && <View>
                <Text style={[styles.subTitle, {
              color: colors.ink
            }]}>
                  Storage ({activeRoom.storedProducts.length})
                </Text>
                {activeRoom.storedProducts.map(o => <View key={o.id} style={[styles.storedRow, {
              backgroundColor: colors.surface,
              borderColor: colors.line
            }]}>
                    <Ionicons name="archive-outline" size={16} color={colors.muted} />
                    <Text numberOfLines={1} style={[styles.storedName, {
                color: colors.ink
              }]}>
                      {o.name}
                    </Text>
                    <Text style={[styles.panelHint, {
                color: colors.muted
              }]}>
                      {o.dimensions.width.toFixed(1)} × {o.dimensions.depth.toFixed(1)} m
                    </Text>
                    <Pressable onPress={() => placeFromStorage(o.id)} style={[styles.smallActionBtn, {
                borderColor: colors.line
              }]}>
                      <Ionicons name="enter-outline" size={15} color={colors.ink} />
                      <Text style={[styles.smallActionText, {
                  color: colors.ink
                }]}>
                        Place
                      </Text>
                    </Pressable>
                  </View>)}
              </View>}

            <Text style={[styles.subTitle, {
          color: colors.ink
        }]}>
              Store furniture &amp; fixtures
            </Text>
            <View style={styles.catalogList}>
              {scanCatalog.filter(p => p.scanSpace?.materialType === 'object').map(p => <Pressable key={p._id} onPress={() => addObject(p)} style={[styles.catalogRow, {
            backgroundColor: colors.surface,
            borderColor: 'transparent'
          }]}>
                    <View style={[styles.catSwatch, {
              backgroundColor: p.scanSpace?.color || '#b2956e',
              alignItems: 'center',
              justifyContent: 'center'
            }]}>
                      <MaterialCommunityIcons name="cube-outline" size={18} color="#ffffff" />
                    </View>
                    <View style={{
              flex: 1,
              gap: 2
            }}>
                      <Text style={[styles.catName, {
                color: colors.ink
              }]} numberOfLines={1}>
                        {p.name}
                      </Text>
                      <Text style={[styles.catPrice, {
                color: colors.muted
              }]}>
                        {formatPrice(p.sellingPrice)}
                      </Text>
                    </View>
                    <Ionicons name="add-circle-outline" size={20} color={colors.link} />
                  </Pressable>)}
            </View>
          </View>}

        {/* ROOM / MEASURE TAB */}
        {tab === 'measure' && <View style={styles.tabBody}>
            <Text style={[styles.panelTitle, {
          color: colors.ink
        }]}>
              Your room, measured.
            </Text>

            <View style={[styles.totalsCard, {
          backgroundColor: colors.surface,
          borderColor: colors.line
        }]}>
              <View style={styles.totalStat}>
                <Text style={[styles.totalNum, {
              color: colors.ink
            }]}>
                  {areas.floor.toFixed(2)} m²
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
                  {areas.wallNet.toFixed(2)} m²
                </Text>
                <Text style={[styles.totalSub, {
              color: colors.muted
            }]}>
                  paintable walls
                </Text>
              </View>
            </View>

            <Text style={[styles.panelHint, {
          color: colors.muted
        }]}>
              Ceiling height: {activeRoom.ceilingHeight.toFixed(2)} m ·{' '}
              {activeRoom.walls.length} walls ·{' '}
              {activeRoom.placedProducts.length} objects
            </Text>

            <Pressable onPress={() => {
          setReviewDraft(clone(activeRoom));
          router.push('/scanspace/review');
        }} style={[styles.outlineBtn, {
          borderColor: colors.line
        }]}>
              <MaterialCommunityIcons name="ruler" size={17} color={colors.ink} />
              <Text style={[styles.outlineBtnText, {
            color: colors.ink
          }]}>
                Edit measurements &amp; openings
              </Text>
            </Pressable>

            <Pressable onPress={() => void handleExportRoom()} style={[styles.outlineBtn, {
          borderColor: colors.line
        }]}>
              <Ionicons name="share-outline" size={17} color={colors.ink} />
              <Text style={[styles.outlineBtnText, {
            color: colors.ink
          }]}>
                Export room JSON
              </Text>
            </Pressable>

            <Pressable onPress={() => {
          resetDesign();
          setNotice('Design reset to original room.');
        }} style={[styles.outlineBtn, {
          borderColor: colors.line
        }]}>
              <Ionicons name="refresh-outline" size={17} color={colors.ink} />
              <Text style={[styles.outlineBtnText, {
            color: colors.ink
          }]}>
                Reset design to original
              </Text>
            </Pressable>

            <View style={[styles.metaCard, {
          backgroundColor: colors.surface,
          borderColor: colors.line
        }]}>
              <Text style={[styles.subTitle, {
            color: colors.ink
          }]}>
                Capture info
              </Text>
              <Text style={[styles.panelHint, {
            color: colors.muted
          }]}>
                Mode: {modeBadgeLabel}
                {'\n'}Device: {activeRoom.scanMetadata.deviceInfo || 'iPhone'}
                {'\n'}Storage: Saved locally on this device
              </Text>
            </View>
          </View>}

        {/* ESTIMATE TAB */}
        {tab === 'estimate' && <View style={styles.tabBody}>
            <Text style={[styles.panelTitle, {
          color: colors.ink
        }]}>
              From room to reservation.
            </Text>
            <Text style={[styles.panelHint, {
          color: colors.muted
        }]}>
              Choose store products in Surfaces and Objects, then calculate
              exact cans, boxes, and branch availability.
            </Text>

            {/* Branch picker */}
            <Pressable onPress={() => setBranchModalOpen(true)} style={[styles.selectBox, {
          backgroundColor: colors.surface,
          borderColor: colors.line
        }]}>
              <Ionicons name="location-outline" size={18} color={colors.link} />
              <Text style={[styles.selectBoxText, {
            color: colors.ink
          }]}>
                {selectedBranch ? `${selectedBranch.name} (${selectedBranch.code})` : 'Choose pickup branch'}
              </Text>
              <Ionicons name="chevron-down" size={18} color={colors.muted} />
            </Pressable>

            {/* Coats & Waste Allowance steppers */}
            <View style={styles.twoCol}>
              <View style={[styles.settingBox, {
            backgroundColor: colors.surface,
            borderColor: colors.line
          }]}>
                <Text style={[styles.stepperLabel, {
              color: colors.muted
            }]}>
                  Wall coats
                </Text>
                <View style={styles.settingStepper}>
                  <Pressable onPress={() => safeEdit(r => {
                const next = Math.max(1, r.walls[0].material.coats - 1);
                r.walls.forEach(w => {
                  w.material.coats = next;
                });
              })} style={[styles.miniStep, {
                backgroundColor: colors.background
              }]}>
                    <Ionicons name="remove" size={15} color={colors.ink} />
                  </Pressable>
                  <Text style={[styles.settingVal, {
                color: colors.ink
              }]}>
                    {activeRoom.walls[0].material.coats}
                  </Text>
                  <Pressable onPress={() => safeEdit(r => {
                const next = Math.min(6, r.walls[0].material.coats + 1);
                r.walls.forEach(w => {
                  w.material.coats = next;
                });
              })} style={[styles.miniStep, {
                backgroundColor: colors.background
              }]}>
                    <Ionicons name="add" size={15} color={colors.ink} />
                  </Pressable>
                </View>
              </View>

              <View style={[styles.settingBox, {
            backgroundColor: colors.surface,
            borderColor: colors.line
          }]}>
                <Text style={[styles.stepperLabel, {
              color: colors.muted
            }]}>
                  Allowance
                </Text>
                <View style={styles.settingStepper}>
                  <Pressable onPress={() => safeEdit(r => {
                const next = Math.max(0, Math.round((r.floorMaterial.waste - 0.05) * 100) / 100);
                r.walls.forEach(w => {
                  w.material.waste = next;
                });
                r.floorMaterial.waste = next;
              })} style={[styles.miniStep, {
                backgroundColor: colors.background
              }]}>
                    <Ionicons name="remove" size={15} color={colors.ink} />
                  </Pressable>
                  <Text style={[styles.settingVal, {
                color: colors.ink
              }]}>
                    {Math.round(activeRoom.floorMaterial.waste * 100)}%
                  </Text>
                  <Pressable onPress={() => safeEdit(r => {
                const next = Math.min(0.5, Math.round((r.floorMaterial.waste + 0.05) * 100) / 100);
                r.walls.forEach(w => {
                  w.material.waste = next;
                });
                r.floorMaterial.waste = next;
              })} style={[styles.miniStep, {
                backgroundColor: colors.background
              }]}>
                    <Ionicons name="add" size={15} color={colors.ink} />
                  </Pressable>
                </View>
              </View>
            </View>

            <Pressable onPress={() => handleCalculate(false)} style={[styles.primaryBtn, {
          backgroundColor: colors.accent
        }]}>
              <Text style={[styles.primaryBtnText, {
            color: colors.onAccent
          }]}>
                Calculate materials
              </Text>
            </Pressable>

            {estimate && <View style={styles.estimateBlock}>
                <View style={[styles.estimateTotalCard, {
            backgroundColor: colors.surface
          }]}>
                  <Text style={[styles.totalSub, {
              color: colors.muted
            }]}>
                    Current branch estimate ({selectedBranch?.code})
                  </Text>
                  <Text style={[styles.estimateGrandTotal, {
              color: colors.ink
            }]}>
                    {formatPrice(estimate.total)}
                  </Text>
                </View>

                {estimate.items.length === 0 ? <Text style={[styles.panelHint, {
            color: colors.muted
          }]}>
                    No purchasable products selected yet. Apply a store product
                    in Surfaces or Objects first.
                  </Text> : <>
                    {estimate.calculations.map((calc, idx) => <View key={idx} style={[styles.calcCard, {
              backgroundColor: colors.background,
              borderColor: colors.line
            }]}>
                        <Text style={[styles.calcName, {
                color: colors.ink
              }]}>
                          {calc.name}
                        </Text>
                        <Text style={[styles.calcDetail, {
                color: colors.muted
              }]}>
                          Measured: {(calc.grossArea ?? calc.area).toFixed(2)} m²
                          {calc.openingArea ? ` − ${calc.openingArea.toFixed(2)} m² openings` : ''}
                          {calc.coats ? ` · ${calc.coats} coats` : ''}
                          {'\n'}Coverage: {calc.coverage}{' '}
                          {calc.kind === 'paint' ? 'm²/L/coat' : 'm²/box'} ·
                          Allowance: {Math.round(calc.waste * 100)}%{'\n'}
                          Required: {calc.required.toFixed(2)} {calc.unit}
                          {calc.packages ? ` (${calc.packages.map(p => `${p.quantity} × ${p.volume} L`).join(' + ')})` : ''}
                        </Text>
                      </View>)}

                    <View style={styles.linesList}>
                      {estimate.items.map(line => <View key={line.productId} style={[styles.estLineRow, {
                borderTopColor: colors.line
              }]}>
                          <View style={{
                  flex: 1,
                  gap: 2
                }}>
                            <Text style={[styles.estLineName, {
                    color: colors.ink
                  }]}>
                              {line.name}
                            </Text>
                            <Text style={[styles.estLineMeta, {
                    color: line.inStock ? colors.success : colors.danger
                  }]}>
                              {line.quantity} × {formatPrice(line.unitPrice)} ·{' '}
                              {line.inStock ? `Available (${line.available})` : `Insufficient stock (${line.available})`}
                            </Text>
                          </View>
                          <Text style={[styles.estLineTotal, {
                  color: colors.ink
                }]}>
                            {formatPrice(line.total)}
                          </Text>
                        </View>)}
                    </View>

                    <Pressable disabled={!estimate.canAdd} onPress={() => handleCalculate(true)} style={[styles.primaryBtn, {
              backgroundColor: colors.accent,
              opacity: estimate.canAdd ? 1 : 0.45
            }]}>
                      <Ionicons name="cart-outline" size={18} color={colors.onAccent} />
                      <Text style={[styles.primaryBtnText, {
                color: colors.onAccent
              }]}>
                        Add materials to cart
                      </Text>
                    </Pressable>
                  </>}
              </View>}
          </View>}
              </ScrollView>
            </View>
          </View>}

        {/* The tabs: under the room, or in the top row when the phone is on its side */}
        {!landscape && !showPaint && <View style={[styles.floatingNavWrap, {
        bottom: safeBottom
      }]}>
          {tabs}
        </View>}

        {/* The colours, under the room so it stays in sight while they are tried */}
        {showPaint && <View pointerEvents="box-none" style={[styles.paintWrap, {
        bottom: safeBottom
      }, landscape ? {
        left: sideLeft + (mode === 'first' ? 112 : 0),
        right: sideRight + (mode === 'first' ? 56 : 0)
      } : {
        left: 10,
        right: 10
      }]}>
            <PaintStrip target={target} note={cabinetWall ? 'This wall is a built-in cabinet, so it keeps its look' : ''} material={wallsAlike ? activeSurface : null} changed={surfaceChanged} wide={landscape} tint={hudGlassTint} onTarget={chooseTarget} onChoose={choice => chooseMaterial({
          color: choice.color,
          kind: target === 'floor' ? choice.kind.toLowerCase() : 'paint',
          productId: '',
          textureUrl: ''
        })} onOriginal={restoreSurface} onTurn={() => chooseMaterial({
          rotation: ((activeRoom.floorMaterial.rotation || 0) + 45) % 180
        })} onMore={() => {
          if (!target) select('walls');
          setTab('surfaces');
          setSheetOpen(true);
        }} onClose={() => {
          setPaintOpen(false);
          select(null);
        }} />
          </View>}
      </View>

      <BranchPickerModal visible={branchModalOpen} selectedBranchId={branchId} onSelect={next => {
      setBranchId(next);
      setEstimate(null);
    }} onClose={() => setBranchModalOpen(false)} />

      {/* Save Room Name Modal */}
      <Modal visible={saveModalOpen} transparent animationType="fade" onRequestClose={() => setSaveModalOpen(false)}>
        <Pressable style={[styles.modalBackdrop, {
        backgroundColor: colors.overlay
      }]} onPress={() => setSaveModalOpen(false)}>
          <Pressable style={[styles.modalCard, {
          backgroundColor: colors.elevated,
          borderColor: colors.line
        }]} onPress={e => e.stopPropagation()}>
            <Text style={[styles.modalTitle, {
            color: colors.ink
          }]}>
              Save your space
            </Text>
            <Text style={[styles.panelHint, {
            color: colors.muted
          }]}>
              Stored privately on this iPhone. You can reopen or export it
              anytime.
            </Text>
            <TextInput style={[styles.modalInput, {
            backgroundColor: colors.surface,
            borderColor: colors.line,
            color: colors.ink
          }]} value={saveName} onChangeText={setSaveName} placeholder="Room name" placeholderTextColor={colors.muted} maxLength={100} autoFocus />
            <View style={styles.modalActions}>
              <Pressable onPress={() => setSaveModalOpen(false)} style={[styles.modalBtn, {
              borderColor: colors.line
            }]}>
                <Text style={[styles.outlineBtnText, {
                color: colors.ink
              }]}>
                  Cancel
                </Text>
              </Pressable>
              <Pressable disabled={!saveName.trim()} onPress={handleSaveModalSubmit} style={[styles.modalBtn, {
              backgroundColor: colors.accent,
              borderColor: colors.accent,
              opacity: saveName.trim() ? 1 : 0.45
            }]}>
                <Text style={[styles.primaryBtnText, {
                color: colors.onAccent
              }]}>
                  Save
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
  stageWrap: {
    flex: 1,
    position: 'relative'
  },
  floatingHeader: {
    position: 'absolute',
    left: 12,
    right: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    zIndex: 12
  },
  floatingBackPill: {
    width: 38,
    height: 38,
    borderRadius: 19
  },
  fillCenterBtn: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center'
  },
  floatingTitlePill: {
    flex: 1,
    minWidth: 0,
    height: 38,
    borderRadius: 19,
    paddingHorizontal: 12,
    justifyContent: 'center'
  },
  roomTitle: {
    fontSize: 13.5,
    fontWeight: '700'
  },
  roomSub: {
    fontSize: 10.5
  },
  floatingActionsPill: {
    height: 38,
    borderRadius: 19,
    paddingHorizontal: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2
  },
  headerActionBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative'
  },
  savePill: {
    height: 30,
    paddingHorizontal: 10,
    borderRadius: 15,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4
  },
  savePillText: {
    fontSize: 11.5,
    fontWeight: '700'
  },
  badge: {
    position: 'absolute',
    top: -1,
    right: -1,
    minWidth: 15,
    height: 15,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3
  },
  badgeText: {
    fontSize: 9,
    fontWeight: '700'
  },
  floatingToast: {
    position: 'absolute',
    left: 14,
    right: 14,
    zIndex: 10,
    borderRadius: Radii.field
  },
  floatingSheetShadow: {
    position: 'absolute',
    zIndex: 15,
    ...Platform.select({
      ios: {
        shadowColor: '#000',
        shadowOpacity: 0.22,
        shadowRadius: 20,
        shadowOffset: {
          width: 0,
          height: 8
        }
      },
      android: {
        elevation: 14
      },
      default: {}
    })
  },
  floatingSheetCard: {
    flex: 1,
    borderRadius: 26,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden'
  },
  sheetHandleWrap: {
    paddingTop: 8,
    paddingBottom: 10,
    paddingHorizontal: Spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 6
  },
  sheetGrabber: {
    width: 36,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center'
  },
  sheetHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10
  },
  sheetTitle: {
    fontSize: 15,
    fontWeight: '700',
    flex: 1
  },
  sheetCloseBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: Radii.pill
  },
  sheetCloseText: {
    fontSize: 12,
    fontWeight: '600'
  },
  selectionWrap: {
    position: 'absolute',
    left: 14,
    right: 14,
    alignItems: 'center',
    zIndex: 16
  },
  selectionBar: {
    height: 48,
    maxWidth: '100%',
    borderRadius: 24,
    paddingLeft: 16,
    paddingRight: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2
  },
  selectionName: {
    flexShrink: 1,
    fontSize: 14,
    fontWeight: '600',
    marginRight: 6
  },
  selectionBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center'
  },
  selectionEdit: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    marginHorizontal: 2
  },
  selectionEditText: {
    fontSize: 13,
    fontWeight: '700'
  },
  floatingNavWrap: {
    position: 'absolute',
    left: 14,
    right: 14,
    zIndex: 16
  },
  floatingNavBar: {
    height: 60,
    borderRadius: 30,
    paddingHorizontal: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4
  },
  paintWrap: {
    position: 'absolute',
    zIndex: 16
  },
  tabsInRow: {
    height: 38,
    borderRadius: 19,
    paddingHorizontal: 2,
    flexDirection: 'row',
    alignItems: 'center'
  },
  tabInRow: {
    height: 34,
    minWidth: 38,
    paddingHorizontal: 9,
    borderRadius: 17,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5
  },
  floatingTabBtn: {
    flex: 1,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2
  },
  toolTabLabel: {
    fontSize: 10.5,
    fontWeight: '600'
  },
  panel: {
    flex: 1
  },
  panelContent: {
    padding: Spacing.lg,
    gap: 12
  },
  banner: {
    padding: 11,
    borderRadius: Radii.field,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8
  },
  bannerText: {
    fontSize: 12,
    fontWeight: '500',
    flex: 1
  },
  tabBody: {
    gap: 12
  },
  panelTitle: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.3
  },
  subTitle: {
    fontSize: 14,
    fontWeight: '700',
    marginTop: 4
  },
  panelHint: {
    fontSize: 12,
    lineHeight: 18
  },
  pillsRow: {
    gap: 8,
    paddingVertical: 2
  },
  selectPill: {
    minHeight: 36,
    paddingHorizontal: 13,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7
  },
  selectPillText: {
    fontSize: 12,
    fontWeight: '600'
  },
  floorOptions: {
    gap: 8
  },
  floorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap'
  },
  inlineLabel: {
    fontSize: 12,
    fontWeight: '600'
  },
  smallChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: Radii.pill
  },
  smallChipText: {
    fontSize: 12,
    fontWeight: '600'
  },
  outlineBtn: {
    minHeight: 44,
    borderRadius: Radii.pill,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16
  },
  outlineBtnText: {
    fontSize: 13,
    fontWeight: '600'
  },
  catalogList: {
    gap: 8
  },
  catalogRow: {
    padding: 11,
    borderRadius: Radii.field,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12
  },
  catSwatch: {
    width: 38,
    height: 38,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.12)'
  },
  catName: {
    fontSize: 13,
    fontWeight: '600'
  },
  catPrice: {
    fontSize: 12
  },
  toggleRow: {
    flexDirection: 'row',
    gap: 8
  },
  toggleChip: {
    flex: 1,
    minHeight: 38,
    borderRadius: Radii.field,
    borderWidth: 1,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6
  },
  toggleText: {
    fontSize: 12,
    fontWeight: '600'
  },
  objectCard: {
    padding: 14,
    borderRadius: Radii.cardSm,
    borderWidth: 1,
    gap: 10
  },
  objName: {
    fontSize: 15,
    fontWeight: '700'
  },
  stepperGrid: {
    flexDirection: 'row',
    gap: 8
  },
  stepperCell: {
    flex: 1,
    gap: 6
  },
  stepperLabel: {
    fontSize: 11,
    fontWeight: '600'
  },
  stepperBtns: {
    flexDirection: 'row',
    gap: 6
  },
  miniStep: {
    flex: 1,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center'
  },
  storedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: Radii.field,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginTop: 6
  },
  storedName: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600'
  },
  objActions: {
    flexDirection: 'row',
    gap: 8
  },
  smallActionBtn: {
    flex: 1,
    minHeight: 38,
    borderRadius: Radii.pill,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6
  },
  smallActionText: {
    fontSize: 12,
    fontWeight: '600'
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
    fontSize: 20,
    fontWeight: '700'
  },
  totalSub: {
    fontSize: 12
  },
  totalDivider: {
    width: 1,
    height: 34
  },
  metaCard: {
    padding: 14,
    borderRadius: Radii.field,
    borderWidth: 1,
    gap: 6
  },
  selectBox: {
    minHeight: 46,
    borderRadius: Radii.field,
    borderWidth: 1,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  selectBoxText: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600'
  },
  twoCol: {
    flexDirection: 'row',
    gap: 10
  },
  settingBox: {
    flex: 1,
    padding: 12,
    borderRadius: Radii.field,
    borderWidth: 1,
    gap: 8
  },
  settingStepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  settingVal: {
    fontSize: 15,
    fontWeight: '700',
    minWidth: 34,
    textAlign: 'center'
  },
  primaryBtn: {
    minHeight: 48,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8
  },
  primaryBtnText: {
    fontSize: 14,
    fontWeight: '700'
  },
  estimateBlock: {
    gap: 12,
    marginTop: 4
  },
  estimateTotalCard: {
    padding: Spacing.lg,
    borderRadius: Radii.field,
    gap: 4
  },
  estimateGrandTotal: {
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: -0.5
  },
  calcCard: {
    padding: 12,
    borderRadius: Radii.field,
    borderWidth: 1,
    gap: 4
  },
  calcName: {
    fontSize: 13,
    fontWeight: '700'
  },
  calcDetail: {
    fontSize: 12,
    lineHeight: 18
  },
  linesList: {
    gap: 2
  },
  estLineRow: {
    borderTopWidth: 1,
    paddingVertical: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 10
  },
  estLineName: {
    fontSize: 13,
    fontWeight: '600'
  },
  estLineMeta: {
    fontSize: 12
  },
  estLineTotal: {
    fontSize: 14,
    fontWeight: '700'
  },
  modalBackdrop: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: Spacing.xl
  },
  modalCard: {
    width: '100%',
    maxWidth: 340,
    borderRadius: Radii.card,
    borderWidth: 1,
    padding: Spacing.xl,
    gap: 12
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700'
  },
  modalInput: {
    minHeight: 46,
    borderRadius: Radii.field,
    borderWidth: 1,
    paddingHorizontal: 14,
    fontSize: 15
  },
  modalActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4
  },
  modalBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: Radii.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center'
  }
});
