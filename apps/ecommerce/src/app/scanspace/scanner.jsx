import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { DeviceMotion } from 'expo-sensors';
import * as Haptics from 'expo-haptics';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Line, Polygon, Rect, Text as SvgText } from 'react-native-svg';
import { getNativeARCapabilities, getNativeScanSpaceARView, startWarmTracking, stopWarmTracking } from '@/modules/scanspace-arkit';
import { GlassSurface } from '@/components/ui/GlassSurface';
import { Radii, Spacing } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { APP_BUILD } from '@/features/scanspace/core/appBuild';
import { area, distance, material, normalizeRoom, placementValid } from '@/features/scanspace/core/domain';
import { buildRoomFromScannedCorners, computeCeilingHeightFromPitch, computeFloorDistanceFromPitch, detectIPhoneScanCapabilities, normalizeAngleDelta, projectCornerXZ } from '@/features/scanspace/core/iphoneMath';
import { startLiveGeoUpload, stopLiveGeoUpload, uploadRawScanCapture } from '@/features/scanspace/core/scanCloudSync';
import { SCAN_DEBUG_RECORDING } from '@/features/scanspace/core/scanDebug';
import { useScanSpaceStore } from '@/features/scanspace/store';
import { randomUuid } from '@/lib/crypto';

const NativeARView = getNativeScanSpaceARView();

const DEMO_CORNER_PRESETS = [{
  dist: 2.6,
  yawDeg: -40
}, {
  dist: 2.9,
  yawDeg: 45
}, {
  dist: 2.7,
  yawDeg: 135
}, {
  dist: 2.5,
  yawDeg: -130
}];

export default function IPhoneScannerScreen() {
  const insets = useSafeAreaInsets();
  const {
    colors
  } = useShopTheme();
  const [permission, requestPermission] = useCameraPermissions();
  const setReviewDraft = useScanSpaceStore(s => s.setReviewDraft);
  const [phase, setPhase] = useState('guide');
  const [engineMode, setEngineMode] = useState('camera-motion');
  const [nativeScanChoice, setNativeScanChoice] = useState('auto');
  const [capabilities, setCapabilities] = useState(null);
  const [nativeCaps] = useState(() => getNativeARCapabilities());

  // Native ARKit view ref + telemetry state
  const nativeARRef = useRef(null);
  const [nativeTelemetry, setNativeTelemetry] = useState(null);
  // Shape photos go up while the scan runs (a scanner build that cannot list them sends them all at Finish)
  const liveGeoKeptRef = useRef(false);
  const listNativeGeoPhotos = useCallback(async () => (await nativeARRef.current?.geoPhotoFiles?.()) || [], []);
  const scanningNative = engineMode === 'native-arkit' && phase !== 'guide';
  useEffect(() => {
    if (!scanningNative) return undefined;
    liveGeoKeptRef.current = false;
    startLiveGeoUpload(listNativeGeoPhotos);
    return () => {
      if (!liveGeoKeptRef.current) stopLiveGeoUpload();
    };
  }, [scanningNative, listNativeGeoPhotos]);

  // Expo Go / fallback camera+motion state
  const [cameraHeight, setCameraHeight] = useState(1.4);
  const [corners, setCorners] = useState([]);
  const [ceilingHeight, setCeilingHeight] = useState(2.7);
  const [ceilingLocked, setCeilingLocked] = useState(false);
  const [error, setError] = useState('');
  const [betaRad, setBetaRad] = useState(Math.PI / 2 - 0.52);
  const [relativeYawRad, setRelativeYawRad] = useState(0);
  const [sensorStreaming, setSensorStreaming] = useState(false);
  const [isBuildingMesh, setIsBuildingMesh] = useState(false);
  const originAlphaRef = useRef(null);
  const smoothBetaRef = useRef(null);
  const smoothYawRef = useRef(0);
  const canUseNativeAR = Boolean(NativeARView && nativeCaps.nativeModuleAvailable && nativeCaps.arkitSupported);
  const waistBanner = nativeTelemetry?.orbitBanner === 'lower';
  const closerBanner = nativeTelemetry?.orbitBanner === 'closer';
  useEffect(() => {
    let active = true;
    void detectIPhoneScanCapabilities().then(caps => {
      if (active) setCapabilities(caps);
    });
    return () => {
      active = false;
    };
  }, []);

  // Find the phone's position while the guide is open, so the scan does not start with that wait.
  // When the live scan starts, the native view takes the running camera over, so it must not be stopped here.
  const isStartingLiveScanRef = useRef(false);
  const warmsUpTracking = phase === 'guide' && canUseNativeAR && !nativeCaps.roomPlanSupported && Boolean(permission?.granted);
  useFocusEffect(useCallback(() => {
    if (!warmsUpTracking) return;
    isStartingLiveScanRef.current = false;
    // After leaving a scan, its own camera session has to stop first
    const timer = setTimeout(startWarmTracking, 600);
    return () => {
      clearTimeout(timer);
      if (!isStartingLiveScanRef.current) stopWarmTracking();
    };
  }, [warmsUpTracking]));

  // Fallback CoreMotion sensor listener (only active in Expo Go camera-motion mode)
  useEffect(() => {
    if (phase === 'guide' || engineMode !== 'camera-motion') return;
    let active = true;
    DeviceMotion.setUpdateInterval(55);
    const sub = DeviceMotion.addListener(data => {
      if (!active || !data?.rotation) return;
      const rawBeta = data.rotation.beta;
      const rawAlpha = data.rotation.alpha;
      if (!Number.isFinite(rawBeta) || !Number.isFinite(rawAlpha)) return;
      setSensorStreaming(true);
      if (smoothBetaRef.current === null) {
        smoothBetaRef.current = rawBeta;
      } else {
        smoothBetaRef.current = smoothBetaRef.current * 0.72 + rawBeta * 0.28;
      }
      if (originAlphaRef.current === null) {
        originAlphaRef.current = rawAlpha;
        smoothYawRef.current = 0;
      } else {
        const targetYaw = normalizeAngleDelta(-(rawAlpha - originAlphaRef.current));
        const step = normalizeAngleDelta(targetYaw - smoothYawRef.current);
        smoothYawRef.current = normalizeAngleDelta(smoothYawRef.current + step * 0.28);
      }
      setBetaRad(smoothBetaRef.current);
      setRelativeYawRad(smoothYawRef.current);
    });
    return () => {
      active = false;
      sub.remove();
    };
  }, [phase, engineMode]);
  const floorReading = useMemo(() => computeFloorDistanceFromPitch(cameraHeight, betaRad), [cameraHeight, betaRad]);
  const lastCornerDist = corners.length ? corners[corners.length - 1].floorDistance : 2.5;
  const ceilingReading = useMemo(() => computeCeilingHeightFromPitch(cameraHeight, lastCornerDist, betaRad), [cameraHeight, lastCornerDist, betaRad]);
  const liveArea = useMemo(() => {
    if (engineMode === 'native-arkit') {
      return nativeTelemetry?.estimatedArea || 0;
    }
    if (corners.length < 3) return 0;
    return area(corners.map(c => ({
      x: c.x,
      z: c.z
    })));
  }, [corners, engineMode, nativeTelemetry]);
  async function beginScan(mode, arPreference = 'auto') {
    setError('');
    setIsBuildingMesh(false);
    setCorners([]);
    setNativeTelemetry(null);
    setCeilingLocked(false);
    originAlphaRef.current = null;
    smoothBetaRef.current = null;
    smoothYawRef.current = 0;
    if (mode === 'simulator' || Platform.OS === 'web') {
      setEngineMode('simulator');
      setBetaRad(Math.PI / 2 - 0.5);
      setPhase('corners');
      return;
    }
    if (!permission?.granted) {
      const granted = await requestPermission();
      if (!granted.granted) {
        setError('Camera permission is needed to scan with your iPhone camera. Enable it in Settings or try Interactive Demo Mode below.');
        return;
      }
    }
    if (mode === 'native-arkit' && canUseNativeAR) {
      isStartingLiveScanRef.current = arPreference === 'arkit-autoscan';
      setNativeScanChoice(arPreference);
      setEngineMode('native-arkit');
      setPhase('corners');
      return;
    }
    setEngineMode('camera-motion');
    setPhase('corners');
  }
  function handleNativeRoomCaptured(payload) {
    setIsBuildingMesh(false);
    try {
      const safePolygon = payload.floorPolygon.map(p => ({
        x: Math.round(p.x * 100) / 100,
        z: Math.round(p.z * 100) / 100
      }));
      const safeCeiling = Math.max(1.9, Math.min(6, Math.round(payload.ceilingHeight * 100) / 100));
      const validObjects = (payload.placedProducts || []).map(o => ({
        id: o.id || randomUuid(),
        productId: '',
        name: o.name || 'Scanned object',
        modelUrl: '',
        color: o.color || '#a88b6d',
        position: o.position,
        rotation: o.rotation || 0,
        dimensions: o.dimensions
      })).filter(obj => placementValid(obj, safePolygon) && obj.position.y + obj.dimensions.height <= safeCeiling);
      const wallColor = typeof payload.sampledWallColor === 'string' && /^#[0-9a-f]{6}$/i.test(payload.sampledWallColor)
        ? payload.sampledWallColor
        : '#eee8dd';
      const floorColor = typeof payload.sampledFloorColor === 'string' && /^#[0-9a-f]{6}$/i.test(payload.sampledFloorColor)
        ? payload.sampledFloorColor
        : '#b99d7a';
      const built = normalizeRoom({
        name: payload.mode === 'lidar' ? 'RoomPlan LiDAR Scan' : 'ARKit Scanned Room',
        floorPolygon: safePolygon,
        ceilingHeight: safeCeiling,
        floorMaterial: material({
          kind: 'wood',
          color: floorColor,
          tileSize: 0.22
        }),
        walls: safePolygon.map((start, idx) => {
          const baseCol = payload.scanMesh?.wallBaseColors?.[idx];
          const perWallColor = typeof baseCol === 'string' && /^#[0-9a-f]{6}$/i.test(baseCol) ? baseCol : wallColor;
          return {
            id: `wall-${idx}`,
            start,
            end: safePolygon[(idx + 1) % safePolygon.length],
            height: safeCeiling,
            inferred: Boolean(payload.wallsInferred?.[idx]),
            openings: [],
            material: material({
              color: perWallColor,
              kind: 'paint'
            })
          };
        }),
        placedProducts: validObjects,
        capturedMesh: Array.isArray(payload.capturedMesh) ? payload.capturedMesh : [],
        scanMesh: payload.scanMesh || null,
        scanMetadata: {
          mode: payload.mode,
          depthSupported: payload.mode === 'lidar' || Boolean(payload.depthSupported),
          capturedColorSupported: true,
          depthFrames: Number.isFinite(payload.depthFrames) ? payload.depthFrames : safePolygon.length * 16,
          pointCount: Number.isFinite(payload.pointCount) ? payload.pointCount : safePolygon.length * 640,
          confidence: Number.isFinite(payload.confidence) ? payload.confidence : (payload.mode === 'lidar' ? 0.97 : 0.88),
          partial: Boolean(payload.partial),
          coverage: Number.isFinite(payload.coverage) ? payload.coverage : 100,
          inferredWallCount: Number.isFinite(payload.inferredWallCount) ? payload.inferredWallCount : 0,
          deviceInfo: payload.deviceInfo || 'Apple ARKit',
          appBuild: APP_BUILD,
          captureAudit:
            payload.captureAudit && typeof payload.captureAudit === 'object' && !Array.isArray(payload.captureAudit)
              ? payload.captureAudit
              : null,
          debugRecording: SCAN_DEBUG_RECORDING ? payload.debugRecording : null
        }
      });
      if (Platform.OS !== 'web') {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
      setReviewDraft(built);
      void uploadRawScanCapture(built, {
        onEnhanced: enhancedMesh => {
          useScanSpaceStore.getState().applyEnhancedScanMesh(built.scanMesh?.rawCaptureUri, enhancedMesh);
        }
      });
      router.replace('/scanspace/processing');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Scanned geometry could not form a valid closed room. Try scanning wider corners.');
    }
  }
  function handleMarkCorner() {
    setError('');
    if (engineMode === 'native-arkit') {
      if (Platform.OS !== 'web') {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      }
      void nativeARRef.current?.markCorner();
      return;
    }
    if (engineMode === 'simulator') {
      const preset = DEMO_CORNER_PRESETS[corners.length % DEMO_CORNER_PRESETS.length];
      const yaw = preset.yawDeg * Math.PI / 180;
      const pt = projectCornerXZ(preset.dist, yaw);
      if (Platform.OS !== 'web') {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      }
      setCorners(prev => [...prev, {
        id: randomUuid(),
        x: pt.x,
        z: pt.z,
        floorDistance: preset.dist,
        headingRad: yaw,
        pitchDownDeg: 28
      }]);
      return;
    }
    if (!floorReading.valid) {
      setError(floorReading.guidance);
      return;
    }
    const heading = corners.length === 0 ? 0 : relativeYawRad;
    const pt = projectCornerXZ(floorReading.distanceMeters, heading);
    if (corners.length > 0 && distance(corners[corners.length - 1], pt) < 0.3) {
      setError('Turn toward the next room corner before marking.');
      return;
    }
    if (Platform.OS !== 'web') {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    }
    setCorners(prev => [...prev, {
      id: randomUuid(),
      x: pt.x,
      z: pt.z,
      floorDistance: floorReading.distanceMeters,
      headingRad: heading,
      pitchDownDeg: floorReading.pitchDownDeg
    }]);
  }
  function handleUndoCorner() {
    setError('');
    if (engineMode === 'native-arkit') {
      void nativeARRef.current?.undoCorner();
      return;
    }
    setCorners(prev => prev.slice(0, -1));
  }
  function handleLockCeiling() {
    if (engineMode === 'native-arkit') {
      void nativeARRef.current?.captureCeiling();
      setCeilingHeight(nativeTelemetry?.liveCeilingHeight || 2.7);
      setCeilingLocked(true);
      if (Platform.OS !== 'web') {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
      return;
    }
    const nextHeight = engineMode === 'simulator' ? 2.75 : ceilingReading.valid ? ceilingReading.ceilingMeters : ceilingHeight;
    setCeilingHeight(nextHeight);
    setCeilingLocked(true);
    if (Platform.OS !== 'web') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }
  }
  function handleBuildRoom() {
    if (isBuildingMesh) return;
    setError('');
    if (engineMode === 'native-arkit') {
      setIsBuildingMesh(true);
      // the photos sent so far stay for the upload at Finish
      liveGeoKeptRef.current = true;
      stopLiveGeoUpload(false);
      void nativeARRef.current?.finishScan();
      return;
    }
    try {
      const built = buildRoomFromScannedCorners(corners, ceilingHeight, {
        name: 'iPhone Scanned Room',
        hasLiDAR: capabilities?.hasLiDARHardware,
        deviceModel: capabilities?.deviceModel
      });
      setReviewDraft(built);
      void uploadRawScanCapture(built, {
        onEnhanced: enhancedMesh => {
          useScanSpaceStore.getState().applyEnhancedScanMesh(built.scanMesh?.rawCaptureUri, enhancedMesh);
        }
      });
      router.replace('/scanspace/processing');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not build room outline.');
    }
  }
  function renderMiniMap() {
    const mapSize = 114;
    const pts = engineMode === 'native-arkit' ? nativeTelemetry?.corners || [] : corners.map(c => ({
      x: c.x,
      z: c.z
    }));
    const wallFlags = engineMode === 'native-arkit' ? nativeTelemetry?.wallsInferred || [] : [];
    const camPose = engineMode === 'native-arkit' ? nativeTelemetry?.cameraPose : null;

    if (engineMode === 'native-arkit' && camPose) {
      const boxPts = [...pts, { x: camPose.x, z: camPose.z }];
      const minX = Math.min(...boxPts.map(p => p.x));
      const maxX = Math.max(...boxPts.map(p => p.x));
      const minZ = Math.min(...boxPts.map(p => p.z));
      const maxZ = Math.max(...boxPts.map(p => p.z));
      const span = Math.max(2.2, maxX - minX, maxZ - minZ);
      const midX = (minX + maxX) * 0.5;
      const midZ = (minZ + maxZ) * 0.5;
      const pad = 14;
      const scale = (mapSize - pad * 2) / span;
      const toMap = (x, z) => ({
        mx: mapSize / 2 + (x - midX) * scale,
        my: mapSize / 2 + (z - midZ) * scale
      });
      const polyStr = pts.map(c => {
        const p = toMap(c.x, c.z);
        return `${p.mx.toFixed(1)},${p.my.toFixed(1)}`;
      }).join(' ');
      const camPt = toMap(camPose.x, camPose.z);
      const headLen = 14;
      const headX = camPt.mx + (camPose.dirX || 0) * headLen;
      const headY = camPt.my + (camPose.dirZ || -1) * headLen;
      const scannedCount = nativeTelemetry?.wallCount || 0;
      const furnitureItems = nativeTelemetry?.furnitureItems || [];

      return <View style={styles.miniMap}>
          <Svg width={mapSize} height={mapSize}>
            {pts.length >= 3 && <Polygon points={polyStr} fill="rgba(255,156,114,0.20)" stroke="none" />}
            {pts.length >= 2 && pts.map((c, idx) => {
            const next = pts[(idx + 1) % pts.length];
            const p1 = toMap(c.x, c.z);
            const p2 = toMap(next.x, next.z);
            const inferred = Boolean(wallFlags[idx]);
            return <Line key={`e-${idx}`} x1={p1.mx} y1={p1.my} x2={p2.mx} y2={p2.my} stroke={inferred ? 'rgba(255,255,255,0.45)' : '#ff8a5b'} strokeWidth={inferred ? 1.5 : 2.2} strokeDasharray={inferred ? '3,3' : undefined} />;
          })}
            {pts.map((c, idx) => {
            const p = toMap(c.x, c.z);
            return <React.Fragment key={idx}>
                  <Circle cx={p.mx} cy={p.my} r={3.5} fill="#ffffff" stroke="#bb471b" strokeWidth={1.4} />
                  <SvgText x={p.mx} y={p.my - 6} fontSize={8.5} fontWeight="700" fill="#ffffff" textAnchor="middle">
                    {idx + 1}
                  </SvgText>
                </React.Fragment>;
          })}
            {furnitureItems.map((item, idx) => {
            const p = toMap(item.x - item.w / 2, item.z - item.d / 2);
            const focused = idx === nativeTelemetry?.furnitureFocus;
            return <Rect key={`f-${idx}`} x={p.mx} y={p.my} width={Math.max(3, item.w * scale)} height={Math.max(3, item.d * scale)} rx={2} fill={item.done ? 'rgba(74,222,128,0.55)' : 'rgba(251,191,36,0.55)'} stroke={focused ? '#ffffff' : 'none'} strokeWidth={focused ? 1.5 : 0} />;
          })}
            <Line x1={camPt.mx} y1={camPt.my} x2={headX} y2={headY} stroke="#38bdf8" strokeWidth={2} strokeLinecap="round" />
            <Circle cx={camPt.mx} cy={camPt.my} r={4} fill="#38bdf8" stroke="#ffffff" strokeWidth={1.2} />
          </Svg>
          <Text style={styles.miniMapCaption}>
            {pts.length >= 3 ? `${scannedCount}/${pts.length} walls${liveArea > 0.5 ? ` · ${liveArea.toFixed(1)} m²` : ''}` : 'Scanning…'}
          </Text>
        </View>;
    }

    const allPts = [{
      x: 0,
      z: 0
    }, ...pts];
    const maxCoord = Math.max(2.5, ...allPts.map(p => Math.max(Math.abs(p.x), Math.abs(p.z))));
    const scale = mapSize * 0.38 / maxCoord;
    const toMap = (x, z) => ({
      mx: mapSize / 2 + x * scale,
      my: mapSize / 2 + z * scale
    });
    const polyStr = pts.map(c => {
      const p = toMap(c.x, c.z);
      return `${p.mx.toFixed(1)},${p.my.toFixed(1)}`;
    }).join(' ');
    const aimLen = 28;
    const aimX = mapSize / 2 + Math.sin(relativeYawRad) * aimLen;
    const aimY = mapSize / 2 - Math.cos(relativeYawRad) * aimLen;
    return <View style={styles.miniMap}>
        <Svg width={mapSize} height={mapSize}>
          {engineMode !== 'native-arkit' && <Line x1={mapSize / 2} y1={mapSize / 2} x2={aimX} y2={aimY} stroke="rgba(255,156,114,0.85)" strokeWidth={2} strokeDasharray="3,3" />}
          {pts.length >= 3 && <Polygon points={polyStr} fill="rgba(255,156,114,0.28)" stroke="#ff9c72" strokeWidth={1.8} />}
          {pts.length === 2 && <Line x1={toMap(pts[0].x, pts[0].z).mx} y1={toMap(pts[0].x, pts[0].z).my} x2={toMap(pts[1].x, pts[1].z).mx} y2={toMap(pts[1].x, pts[1].z).my} stroke="#ff9c72" strokeWidth={2} />}
          {pts.map((c, idx) => {
          const p = toMap(c.x, c.z);
          return <React.Fragment key={idx}>
                <Circle cx={p.mx} cy={p.my} r={4} fill="#ffffff" stroke="#bb471b" strokeWidth={1.5} />
                <SvgText x={p.mx} y={p.my - 7} fontSize={9} fontWeight="700" fill="#ffffff" textAnchor="middle">
                  {idx + 1}
                </SvgText>
              </React.Fragment>;
        })}
          <Circle cx={mapSize / 2} cy={mapSize / 2} r={4} fill="#38bdf8" />
        </Svg>
        <Text style={styles.miniMapCaption}>
          {pts.length} {pts.length === 1 ? 'corner' : 'corners'}
          {liveArea > 0.5 ? ` · ${liveArea.toFixed(1)} m²` : ''}
        </Text>
      </View>;
  }

  // Onboarding Guide View
  if (phase === 'guide') {
    const sensorBadge = canUseNativeAR
      ? nativeCaps.roomPlanSupported
        ? 'Apple RoomPlan LiDAR + ARKit Active'
        : nativeCaps.neuralDepthAvailable
          ? 'Apple ARKit + Neural Depth Active'
          : 'Apple ARKit 3D Scan Active'
      : capabilities?.captureLabel || 'Expo Go Motion Fallback';
    return <View style={[styles.guideScreen, {
      backgroundColor: colors.background,
      paddingTop: Math.max(insets.top, 12)
    }]}>
        <View style={styles.guideHeader}>
          <Pressable onPress={() => router.back()} style={[styles.backRound, {
          backgroundColor: colors.surface
        }]}>
            <Ionicons name="arrow-back" size={20} color={colors.ink} />
          </Pressable>
          <Text style={[styles.guideHeaderTitle, {
          color: colors.ink
        }]}>
            iPhone Room Scanner
          </Text>
          <View style={{
          width: 40
        }} />
        </View>

        <ScrollView contentContainerStyle={styles.guideContent} showsVerticalScrollIndicator={false}>
          <View style={[styles.sensorPill, {
          backgroundColor: colors.accentSoft
        }]}>
            <MaterialCommunityIcons name="cube-scan" size={18} color={colors.link} />
            <Text style={[styles.sensorPillText, {
            color: colors.link
          }]}>
              {sensorBadge}
            </Text>
          </View>

          <Text style={[styles.guideTitle, {
          color: colors.ink
        }]}>
            Bring your space into ScanSpace.
          </Text>
          <Text style={[styles.guideLead, {
          color: colors.muted
        }]}>
            {canUseNativeAR
              ? nativeCaps.roomPlanSupported
                ? 'Your iPhone supports Apple RoomPlan LiDAR auto-scan, ARKit + Neural Depth Live Scan, and ARKit Tap-to-Measure.'
                : nativeCaps.neuralDepthAvailable
                  ? 'Your iPhone runs Apple ARKit + on-device Neural Depth to scan walls and floors automatically in 3D — no LiDAR or manual tapping needed.'
                  : 'Your iPhone uses ARKit 3D SLAM point clouds and plane reconstruction to scan rooms automatically without LiDAR.'
              : 'Running inside Expo Go (motion corner fallback). Install the standalone .ipa via GitHub Actions + Sideloadly/SideStore to unlock hands-free ARKit + Neural Depth scanning on your iPhone.'}
          </Text>

          <View style={[styles.guideCard, {
          backgroundColor: colors.surface,
          borderColor: colors.line
        }]}>
            <Text style={[styles.guideCardHeading, {
            color: colors.ink
          }]}>
              {canUseNativeAR ? 'Hands-free 3D room scanning' : 'How scanning works'}
            </Text>
            {[{
            icon: 'scan-outline',
            title: canUseNativeAR && nativeCaps.roomPlanSupported
              ? '1. LiDAR RoomPlan Auto-Scan (Pro)'
              : '1. Live 3D Auto-Scan (Works on iPhone 14 & non-LiDAR)',
            desc: canUseNativeAR && nativeCaps.roomPlanSupported
              ? 'Pan slowly around your room — LiDAR detects walls, doors, windows, and furniture automatically.'
              : 'Walk 1–2 slow steps while sweeping your floor and walls — Neural Depth + ARKit reconstructs straight walls and sharp corners automatically.'
          }, {
            icon: 'resize-outline',
            title: '2. Automatic Straight-Wall Fit',
            desc: 'Live 3D points snap into straight walls and rectangular or L-shaped corners — even if you only scan part of the room.'
          }, {
            icon: 'cube-outline',
            title: '3. Customize in Three.js 3D',
            desc: 'Test Anchor Hardware paints, PBR wood/stone flooring, furniture placement, and exact material estimates.'
          }].map(step => <View key={step.title} style={styles.guideStep}>
                <View style={[styles.guideStepIcon, {
              backgroundColor: colors.background
            }]}>
                  <Ionicons name={step.icon} size={20} color={colors.link} />
                </View>
                <View style={{
              flex: 1,
              gap: 2
            }}>
                  <Text style={[styles.guideStepTitle, {
                color: colors.ink
              }]}>
                    {step.title}
                  </Text>
                  <Text style={[styles.guideStepDesc, {
                color: colors.muted
              }]}>
                    {step.desc}
                  </Text>
                </View>
              </View>)}
          </View>

          {!canUseNativeAR && <View style={[styles.heightCard, {
          backgroundColor: colors.surface,
          borderColor: colors.line
        }]}>
              <View style={{
            flex: 1
          }}>
                <Text style={[styles.heightTitle, {
              color: colors.ink
            }]}>
                  Holding height (Expo Go mode)
                </Text>
                <Text style={[styles.heightDesc, {
              color: colors.muted
            }]}>
                  Height of your iPhone camera from the floor.
                </Text>
              </View>
              <View style={styles.heightStepper}>
                <Pressable onPress={() => setCameraHeight(h => Math.max(1.0, Math.round((h - 0.05) * 100) / 100))} style={[styles.stepCircle, {
              backgroundColor: colors.background
            }]}>
                  <Ionicons name="remove" size={18} color={colors.ink} />
                </Pressable>
                <Text style={[styles.heightValue, {
              color: colors.ink
            }]}>
                  {cameraHeight.toFixed(2)} m
                </Text>
                <Pressable onPress={() => setCameraHeight(h => Math.min(1.9, Math.round((h + 0.05) * 100) / 100))} style={[styles.stepCircle, {
              backgroundColor: colors.background
            }]}>
                  <Ionicons name="add" size={18} color={colors.ink} />
                </Pressable>
              </View>
            </View>}

          {Boolean(error) && <View style={[styles.errorBox, {
          backgroundColor: colors.dangerSoft
        }]}>
              <Text style={[styles.errorText, {
            color: colors.danger
          }]}>
                {error}
              </Text>
            </View>}

          {warmsUpTracking && <Text style={[styles.guideStepDesc, {
          color: colors.muted
        }]}>
              The camera is already on to find the phone&apos;s position. Nothing is saved yet. Take a small step to the side before you start.
            </Text>}

          {canUseNativeAR ? <>
              {nativeCaps.roomPlanSupported ? (
                <Pressable onPress={() => void beginScan('native-arkit', 'roomplan')} style={[styles.primaryBtn, {
                  backgroundColor: colors.accent
                }]}>
                  <MaterialCommunityIcons name="cube-scan" size={20} color={colors.onAccent} />
                  <Text style={[styles.primaryBtnText, {
                    color: colors.onAccent
                  }]}>
                    Start LiDAR RoomPlan Scan
                  </Text>
                </Pressable>
              ) : (
                <Pressable onPress={() => void beginScan('native-arkit', 'arkit-autoscan')} style={[styles.primaryBtn, {
                  backgroundColor: colors.accent
                }]}>
                  <MaterialCommunityIcons name="cube-scan" size={20} color={colors.onAccent} />
                  <Text style={[styles.primaryBtnText, {
                    color: colors.onAccent
                  }]}>
                    Start Live 3D Room Scan
                  </Text>
                </Pressable>
              )}

              <Pressable onPress={() => void beginScan('native-arkit', 'arkit-measure')} style={[styles.outlineBtn, {
                borderColor: colors.line
              }]}>
                <Ionicons name="resize-outline" size={19} color={colors.ink} />
                <Text style={[styles.outlineBtnText, {
                  color: colors.ink
                }]}>
                  Precision Tap-to-Measure Corners
                </Text>
              </Pressable>
            </> : <Pressable onPress={() => void beginScan('camera-motion')} style={[styles.primaryBtn, {
          backgroundColor: colors.accent
        }]}>
              <Ionicons name="camera" size={20} color={colors.onAccent} />
              <Text style={[styles.primaryBtnText, {
            color: colors.onAccent
          }]}>
                Start Expo Go Camera Fallback
              </Text>
            </Pressable>}

          <Pressable onPress={() => void beginScan('simulator')} style={[styles.outlineBtn, {
          borderColor: colors.line
        }]}>
            <Text style={[styles.outlineBtnText, {
            color: colors.ink
          }]}>
              Try Interactive Demo Capture (Simulator)
            </Text>
          </Pressable>
        </ScrollView>
      </View>;
  }

  // Active Native ARKit / RoomPlan or Camera+Motion Fullscreen Scanner
  const isRoomPlanLive = engineMode === 'native-arkit' && (nativeTelemetry?.mode === 'roomplan' || nativeScanChoice === 'roomplan' && nativeCaps.roomPlanSupported);
  const isAutoScanLive = engineMode === 'native-arkit' && !isRoomPlanLive && (nativeTelemetry?.mode === 'arkit-autoscan' || nativeScanChoice === 'arkit-autoscan' || (nativeScanChoice === 'auto' && !nativeCaps.roomPlanSupported));
  const isPanScanMode = isRoomPlanLive || isAutoScanLive;
  const activeCornerCount = engineMode === 'native-arkit' ? nativeTelemetry?.cornerCount || 0 : corners.length;
  const activeWallCount = nativeTelemetry?.wallCount || 0;
  const activeKeyframes = nativeTelemetry?.keyframeCount || 0;
  const furniture = nativeTelemetry?.furnitureItems || [];
  const focusedItem = furniture[nativeTelemetry?.furnitureFocus ?? -1];
  const targetValid = engineMode === 'simulator' || (engineMode === 'native-arkit' ? Boolean(nativeTelemetry?.floorLocked) : phase === 'corners' ? floorReading.valid : ceilingReading.valid);
  return <View style={styles.cameraScreen}>
      {engineMode === 'native-arkit' && NativeARView ? <NativeARView ref={nativeARRef} style={StyleSheet.absoluteFill} scanMode={nativeScanChoice} {...(SCAN_DEBUG_RECORDING ? { debugRecording: true } : null)} active phase={phase === 'ceiling' ? 'ceiling' : 'corners'} onTelemetry={e => setNativeTelemetry(e.nativeEvent)} onRoomCaptured={e => handleNativeRoomCaptured(e.nativeEvent)} onError={e => {
        setIsBuildingMesh(false);
        setError(e.nativeEvent.message);
      }} /> : engineMode === 'simulator' ? <View style={styles.simBackdrop}>
          <MaterialCommunityIcons name="home-floor-a" size={64} color="rgba(255,255,255,0.16)" />
          <Text style={styles.simLabel}>Interactive Demo Capture Mode</Text>
          <Text style={styles.simSub}>
            Tap “Mark Corner” below to simulate aiming at each room corner.
          </Text>
        </View> : <CameraView style={StyleSheet.absoluteFill} facing="back" />}

      {/* Polycam-style Move Device Prompt (visible until tracking & initial 3D grid lock) */}
      {isAutoScanLive && (nativeTelemetry?.trackingState !== 'normal' || (nativeTelemetry?.scannedSurfelCount || 0) < 12) && (
        <View pointerEvents="none" style={styles.moveStartOverlay}>
          <MaterialCommunityIcons name="cellphone-screenshot" size={44} color="rgba(255,255,255,0.9)" />
          <Text style={styles.moveStartText}>
            {nativeTelemetry?.trackingState !== 'normal' ? nativeTelemetry?.guidance || 'Starting the camera…' : 'Tilt slightly down at floor & wall edge to start'}
          </Text>
        </View>
      )}

      {/* Center Reticle (hidden during RoomPlan and ARKit Auto-Scan pan modes) */}
      {!isPanScanMode && <View pointerEvents="none" style={styles.reticleWrap}>
          <View style={[styles.reticleRing, {
        borderColor: targetValid ? '#4ade80' : '#fbbf24'
      }]}>
            <View style={[styles.reticleDot, {
          backgroundColor: targetValid ? '#4ade80' : '#fbbf24'
        }]} />
          </View>
          <View style={styles.distanceChip}>
            <Text style={styles.distanceChipText}>
              {phase === 'corners' ? engineMode === 'simulator' ? `Next corner · ~${DEMO_CORNER_PRESETS[corners.length % DEMO_CORNER_PRESETS.length].dist.toFixed(2)} m` : engineMode === 'native-arkit' ? nativeTelemetry?.floorLocked ? `ARKit · ${(nativeTelemetry.liveDistance || 0).toFixed(2)} m` : 'Scanning floor plane…' : floorReading.valid ? `Floor corner · ${floorReading.distanceMeters.toFixed(2)} m` : `${Math.round(floorReading.pitchDownDeg)}° tilt` : engineMode === 'simulator' ? `Ceiling · ${ceilingHeight.toFixed(2)} m` : engineMode === 'native-arkit' ? `ARKit ceiling · ${(nativeTelemetry?.liveCeilingHeight || ceilingHeight).toFixed(2)} m` : ceilingReading.valid ? `Ceiling · ${ceilingReading.ceilingMeters.toFixed(2)} m` : 'Aim up at ceiling line'}
            </Text>
          </View>
        </View>}

      {/* Top HUD */}
      <View style={[styles.hudTop, {
      paddingTop: Math.max(insets.top, 12) + 4
    }]}>
        <View style={styles.hudTopLeft}>
          <GlassSurface interactive colorScheme="dark" fallbackColor="rgba(18, 18, 22, 0.72)" style={styles.hudCloseBtn}>
            <Pressable onPress={() => setPhase('guide')} style={styles.hudCloseTouch} accessibilityLabel="Exit scanner">
              <Ionicons name="close" size={22} color="#ffffff" />
            </Pressable>
          </GlassSurface>

          <GlassSurface colorScheme="dark" fallbackColor="rgba(18, 18, 22, 0.72)" style={styles.hudStatusCard}>
            <Text style={styles.hudStageKicker}>
              {isRoomPlanLive
                ? 'APPLE ROOMPLAN LIDAR'
                : isAutoScanLive
                  ? nativeTelemetry?.depthEngine === 'neural-depth'
                    ? 'ARKIT + NEURAL DEPTH'
                    : 'ARKIT 3D SLAM SCAN'
                  : phase === 'corners'
                    ? 'STEP 1 OF 2 · FLOOR CORNERS'
                    : 'STEP 2 OF 2 · CEILING HEIGHT'}
            </Text>
            <Text style={styles.hudStageTitle}>
              {isRoomPlanLive
                ? 'Pan slowly around your room'
                : isAutoScanLive
                  ? (nativeTelemetry?.roomWidth > 0 && nativeTelemetry?.roomLength > 0)
                    ? `${nativeTelemetry.roomWidth.toFixed(1)} × ${nativeTelemetry.roomLength.toFixed(1)} m · ${liveArea.toFixed(1)} m²`
                    : activeWallCount > 0
                      ? `${activeWallCount} ${activeWallCount === 1 ? 'wall' : 'walls'} · ${liveArea.toFixed(1)} m²`
                      : nativeTelemetry?.floorLocked
                        ? 'Floor locked · sweep walls'
                        : 'Sweep floor & walls'
                  : phase === 'corners'
                    ? activeCornerCount < 3
                      ? `Mark corner ${activeCornerCount + 1} of 4+`
                      : `${activeCornerCount} corners captured`
                    : ceilingLocked
                      ? `Ceiling set to ${ceilingHeight.toFixed(2)} m`
                      : 'Aim up at ceiling edge'}
            </Text>
            <Text style={styles.hudHint}>
              {engineMode === 'native-arkit' ? nativeTelemetry?.guidance || 'Initializing Apple ARKit…' : engineMode === 'simulator' ? 'Simulator mode active' : !sensorStreaming ? 'Calibrating iPhone gyroscope…' : phase === 'corners' ? floorReading.guidance : ceilingReading.guidance}
            </Text>
          </GlassSurface>
        </View>

        {!isRoomPlanLive && renderMiniMap()}
        {waistBanner && <View style={styles.waistBanner} pointerEvents="none">
            <MaterialCommunityIcons name="arrow-down-bold" size={30} color="#fff" />
            <Text style={styles.waistBannerText}>Lower the phone to waist height and circle the furniture again</Text>
          </View>}
        {closerBanner && <View style={styles.waistBanner} pointerEvents="none">
            <MaterialCommunityIcons name="bookshelf" size={30} color="#fff" />
            <Text style={styles.waistBannerText}>Step in close to the tall shelf and aim into each shelf, then at its sides</Text>
          </View>}
      </View>

      {/* Bottom HUD */}
      <View style={[styles.hudBottom, {
      paddingBottom: Math.max(insets.bottom, 16) + 8
    }]}>
        {Boolean(error) && <View style={styles.hudError}>
            <Text style={styles.hudErrorText}>{error}</Text>
          </View>}

        {isAutoScanLive && (
          <View style={styles.hudMetaBar}>
            <Text style={styles.hudMetaText}>
              {nativeTelemetry?.depthEngine === 'neural-depth' ? 'Neural Depth ✓' : 'SLAM Cloud'} · {nativeTelemetry?.floorLocked ? 'Floor ✓' : 'Floor …'} · {activeWallCount}/{Math.max(activeCornerCount, activeWallCount)} walls · {activeKeyframes} {activeKeyframes === 1 ? 'view' : 'views'} · {nativeTelemetry?.coverage || 0}%
            </Text>
          </View>
        )}

        {isAutoScanLive && furniture.length > 0 && (
          <View style={styles.hudMetaBar}>
            <Text style={styles.hudMetaText}>
              Furniture {furniture.filter(item => item.done).length}/{furniture.length} circled
              {focusedItem ? ` · this item ${focusedItem.sides}/${focusedItem.sidesNeeded} sides` : ''}
            </Text>
            {focusedItem && (
              <View style={styles.orbitTrack}>
                <View style={[styles.orbitFill, { width: `${Math.round(100 * Math.min(1, focusedItem.sides / Math.max(1, focusedItem.sidesNeeded)))}%` }]} />
              </View>
            )}
          </View>
        )}

        {engineMode === 'native-arkit' && !isPanScanMode && !nativeCaps.roomPlanSupported && (
          <View style={styles.hudMetaBar}>
            <Text style={styles.hudMetaText}>
              Precision Tap Mode
            </Text>
            <Pressable
              onPress={() => {
                setError('');
                setNativeTelemetry(null);
                setNativeScanChoice('arkit-autoscan');
                setPhase('corners');
              }}
              style={styles.hudMiniBtn}>
              <Text style={styles.hudMiniBtnText}>Auto-Scan Pan</Text>
            </Pressable>
          </View>
        )}

        {engineMode === 'camera-motion' && phase === 'corners' && <View style={styles.hudMetaBar}>
            <Text style={styles.hudMetaText}>
              Phone height: {cameraHeight.toFixed(2)} m
            </Text>
            <View style={styles.hudMiniBtns}>
              <Pressable onPress={() => setCameraHeight(h => Math.max(1.0, Math.round((h - 0.05) * 100) / 100))} style={styles.hudMiniBtn}>
                <Text style={styles.hudMiniBtnText}>−5cm</Text>
              </Pressable>
              <Pressable onPress={() => setCameraHeight(h => Math.min(1.9, Math.round((h + 0.05) * 100) / 100))} style={styles.hudMiniBtn}>
                <Text style={styles.hudMiniBtnText}>+5cm</Text>
              </Pressable>
            </View>
          </View>}

        {!isPanScanMode && phase === 'ceiling' && <View style={styles.ceilingPresets}>
            <Text style={styles.hudMetaText}>Or pick standard ceiling:</Text>
            <View style={styles.presetRow}>
              {[2.4, 2.7, 3.0, 3.3].map(preset => <Pressable key={preset} onPress={() => {
            setCeilingHeight(preset);
            setCeilingLocked(true);
          }} style={[styles.presetChip, Math.abs(ceilingHeight - preset) < 0.02 && {
            backgroundColor: '#bb471b',
            borderColor: '#ff9c72'
          }]}>
                  <Text style={styles.presetChipText}>
                    {preset.toFixed(1)} m
                  </Text>
                </Pressable>)}
            </View>
          </View>}

        <View style={styles.hudActionRow}>
          {isPanScanMode ? <>
              <Pressable disabled={isBuildingMesh} onPress={() => {
                setIsBuildingMesh(false);
                void nativeARRef.current?.resetScan();
                liveGeoKeptRef.current = false;
                startLiveGeoUpload(listNativeGeoPhotos);
              }} style={[styles.hudSecondaryBtn, isBuildingMesh && {
                opacity: 0.45
              }]}>
                <Ionicons name="refresh" size={18} color="#ffffff" />
                <Text style={styles.hudSecondaryText}>Restart</Text>
              </Pressable>
              <Pressable disabled={isBuildingMesh} onPress={handleBuildRoom} style={[styles.hudCaptureBtn, {
            backgroundColor: '#4ade80',
            opacity: isBuildingMesh ? 0.72 : 1
          }]}>
                <Ionicons name={isBuildingMesh ? 'hourglass-outline' : 'checkmark-circle'} size={22} color="#141416" />
                <Text style={[styles.hudCaptureText, {
              color: '#141416'
            }]}>
                  {isBuildingMesh ? 'Building 3D Room…' : 'Finish & Build 3D Room'}
                </Text>
              </Pressable>
            </> : phase === 'corners' ? <>
              <Pressable disabled={activeCornerCount === 0} onPress={handleUndoCorner} style={[styles.hudSecondaryBtn, activeCornerCount === 0 && {
            opacity: 0.4
          }]}>
                <Ionicons name="arrow-undo" size={18} color="#ffffff" />
                <Text style={styles.hudSecondaryText}>Undo</Text>
              </Pressable>

              <Pressable onPress={handleMarkCorner} style={[styles.hudCaptureBtn, {
            backgroundColor: '#bb471b'
          }]}>
                <Ionicons name="add-circle-outline" size={22} color="#ffffff" />
                <Text style={styles.hudCaptureText}>
                  Mark Corner {activeCornerCount + 1}
                </Text>
              </Pressable>

              <Pressable disabled={activeCornerCount < 3} onPress={() => {
            setError('');
            setPhase('ceiling');
          }} style={[styles.hudNextBtn, activeCornerCount < 3 && {
            opacity: 0.35
          }]}>
                <Text style={styles.hudNextText}>Ceiling</Text>
                <Ionicons name="arrow-forward" size={16} color="#1d1d1f" />
              </Pressable>
            </> : <>
              <Pressable onPress={() => setPhase('corners')} style={styles.hudSecondaryBtn}>
                <Ionicons name="arrow-back" size={18} color="#ffffff" />
                <Text style={styles.hudSecondaryText}>Corners</Text>
              </Pressable>

              <Pressable onPress={handleLockCeiling} style={[styles.hudCaptureBtn, {
            backgroundColor: '#2563eb'
          }]}>
                <Ionicons name="resize-outline" size={20} color="#ffffff" />
                <Text style={styles.hudCaptureText}>Capture Ceiling</Text>
              </Pressable>

              <Pressable onPress={handleBuildRoom} style={[styles.hudNextBtn, {
            backgroundColor: '#4ade80'
          }]}>
                <Text style={styles.hudNextText}>Build 3D</Text>
                <Ionicons name="checkmark" size={17} color="#141416" />
              </Pressable>
            </>}
        </View>
      </View>
    </View>;
}

const styles = StyleSheet.create({
  guideScreen: {
    flex: 1
  },
  guideHeader: {
    paddingHorizontal: Spacing.lg,
    paddingBottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  backRound: {
    width: 40,
    height: 40,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  guideHeaderTitle: {
    fontSize: 16,
    fontWeight: '600'
  },
  guideContent: {
    padding: Spacing.lg,
    paddingBottom: 44,
    gap: 16
  },
  sensorPill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: Radii.pill
  },
  sensorPillText: {
    fontSize: 12,
    fontWeight: '600'
  },
  guideTitle: {
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: -0.7,
    lineHeight: 34
  },
  guideLead: {
    fontSize: 14,
    lineHeight: 21
  },
  guideCard: {
    padding: Spacing.lg,
    borderRadius: Radii.card,
    borderWidth: 1,
    gap: 14
  },
  guideCardHeading: {
    fontSize: 15,
    fontWeight: '700'
  },
  guideStep: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12
  },
  guideStepIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center'
  },
  guideStepTitle: {
    fontSize: 14,
    fontWeight: '600'
  },
  guideStepDesc: {
    fontSize: 12,
    lineHeight: 18
  },
  heightCard: {
    padding: Spacing.lg,
    borderRadius: Radii.cardSm,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12
  },
  heightTitle: {
    fontSize: 14,
    fontWeight: '600'
  },
  heightDesc: {
    fontSize: 12,
    marginTop: 2
  },
  heightStepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10
  },
  stepCircle: {
    width: 34,
    height: 34,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  heightValue: {
    fontSize: 15,
    fontWeight: '700',
    minWidth: 52,
    textAlign: 'center'
  },
  errorBox: {
    padding: 13,
    borderRadius: Radii.field
  },
  errorText: {
    fontSize: 13,
    lineHeight: 19
  },
  primaryBtn: {
    minHeight: 52,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8
  },
  primaryBtnText: {
    fontSize: 15,
    fontWeight: '700'
  },
  outlineBtn: {
    minHeight: 48,
    borderRadius: Radii.pill,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16
  },
  outlineBtnText: {
    fontSize: 14,
    fontWeight: '600'
  },
  cameraScreen: {
    flex: 1,
    backgroundColor: '#0e1113'
  },
  simBackdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: '#1b2226',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
    gap: 10
  },
  simLabel: {
    color: 'rgba(255,255,255,0.75)',
    fontSize: 16,
    fontWeight: '600'
  },
  simSub: {
    color: 'rgba(255,255,255,0.45)',
    fontSize: 13,
    textAlign: 'center'
  },
  moveStartOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingHorizontal: 32
  },
  moveStartText: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'center',
    textShadowColor: 'rgba(0,0,0,0.75)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 6
  },
  reticleWrap: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12
  },
  reticleRing: {
    width: 58,
    height: 58,
    borderRadius: 29,
    borderWidth: 2.5,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.18)'
  },
  reticleDot: {
    width: 10,
    height: 10,
    borderRadius: 5
  },
  distanceChip: {
    backgroundColor: 'rgba(14,17,19,0.78)',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: Radii.pill,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)'
  },
  distanceChipText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '700'
  },
  hudTop: {
    position: 'absolute',
    top: 0,
    left: 12,
    right: 12,
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10
  },
  hudTopLeft: {
    flex: 1,
    gap: 10
  },
  hudCloseBtn: {
    width: 40,
    height: 40,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  hudCloseTouch: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center'
  },
  hudStatusCard: {
    padding: 12,
    borderRadius: 16,
    gap: 3
  },
  hudStageKicker: {
    color: '#ff9c72',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.6
  },
  hudStageTitle: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '700'
  },
  waistBanner: {
    marginTop: Spacing.sm,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    maxWidth: 340,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 16,
    backgroundColor: 'rgba(230,110,40,0.92)'
  },
  waistBannerText: {
    flex: 1,
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
    lineHeight: 21
  },
  hudHint: {
    color: 'rgba(255,255,255,0.75)',
    fontSize: 11,
    lineHeight: 16
  },
  miniMap: {
    backgroundColor: 'rgba(14,17,19,0.78)',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    padding: 6,
    alignItems: 'center'
  },
  miniMapCaption: {
    color: '#ffffff',
    fontSize: 10,
    fontWeight: '600',
    marginTop: 2
  },
  hudBottom: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 0,
    gap: 10
  },
  hudError: {
    backgroundColor: 'rgba(160,50,41,0.9)',
    padding: 10,
    borderRadius: 12
  },
  hudErrorText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center'
  },
  hudMetaBar: {
    backgroundColor: 'rgba(14,17,19,0.75)',
    borderRadius: Radii.pill,
    paddingHorizontal: 14,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  orbitTrack: {
    width: 64,
    height: 6,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.2)',
    overflow: 'hidden'
  },
  orbitFill: {
    height: 6,
    borderRadius: 3,
    backgroundColor: '#4ade80'
  },
  hudMetaText: {
    color: 'rgba(255,255,255,0.88)',
    fontSize: 12,
    fontWeight: '600'
  },
  hudMiniBtns: {
    flexDirection: 'row',
    gap: 8
  },
  hudMiniBtn: {
    backgroundColor: 'rgba(255,255,255,0.16)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: Radii.pill
  },
  hudMiniBtnText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '600'
  },
  ceilingPresets: {
    backgroundColor: 'rgba(14,17,19,0.78)',
    borderRadius: 16,
    padding: 12,
    gap: 8
  },
  presetRow: {
    flexDirection: 'row',
    gap: 8
  },
  presetChip: {
    flex: 1,
    minHeight: 36,
    borderRadius: Radii.pill,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.25)',
    alignItems: 'center',
    justifyContent: 'center'
  },
  presetChipText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '600'
  },
  hudActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  hudSecondaryBtn: {
    minHeight: 52,
    paddingHorizontal: 14,
    borderRadius: Radii.pill,
    backgroundColor: 'rgba(14,17,19,0.78)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.22)',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6
  },
  hudSecondaryText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '600'
  },
  hudCaptureBtn: {
    flex: 1,
    minHeight: 54,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 12
  },
  hudCaptureText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '700'
  },
  hudNextBtn: {
    minHeight: 52,
    paddingHorizontal: 15,
    borderRadius: Radii.pill,
    backgroundColor: '#ffffff',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5
  },
  hudNextText: {
    color: '#141416',
    fontSize: 13,
    fontWeight: '700'
  }
});
