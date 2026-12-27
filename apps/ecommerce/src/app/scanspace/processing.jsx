import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useKeepAwake } from 'expo-keep-awake';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Radii, Spacing } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { normalizeRoom } from '@/features/scanspace/core/domain';
import { enhanceScanWithCloudDA3, getScanCloudSyncState, subscribeScanCloudSync, uploadRawScanCapture } from '@/features/scanspace/core/scanCloudSync';
import { estimateScanProgress, scanProgressLabel } from '@/features/scanspace/core/scanProgress';
import { useScanSpaceStore } from '@/features/scanspace/store';

// A typical scan takes about 11 minutes: 6 for the room, 5 for its furniture and walls
const TIMEOUT_MS = 20 * 60 * 1000;
const TICK_MS = 500;

function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** Fills to value (0-1), sliding between updates so the bar moves smoothly. */
function ProgressBar({ value, trackColor, fillColor }) {
  const [anim] = useState(() => new Animated.Value(value));
  useEffect(() => {
    Animated.timing(anim, {
      toValue: value,
      duration: TICK_MS + 200,
      easing: Easing.linear,
      useNativeDriver: false
    }).start();
  }, [anim, value]);
  const percent = Math.round(value * 100);
  return <View
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: percent }}
      style={[styles.track, { backgroundColor: trackColor }]}>
      <Animated.View style={[styles.fill, {
      backgroundColor: fillColor,
      width: anim.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'], extrapolate: 'clamp' })
    }]} />
    </View>;
}

/** Mounted only while waiting, so auto-lock returns to normal on errors and when leaving. */
function KeepScreenAwake() {
  useKeepAwake();
  return null;
}

/** Shown after a scan while the cloud worker builds the DA3 mesh, then opens the editor. */
export default function ScanProcessingScreen() {
  const insets = useSafeAreaInsets();
  const { colors } = useShopTheme();
  const reviewDraft = useScanSpaceStore(s => s.reviewDraft);
  const [cloudSync, setCloudSync] = useState(() => getScanCloudSyncState());
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [now, setNow] = useState(startedAt);
  const [openError, setOpenError] = useState('');
  // The sync state is shared by every scan, so events from an earlier, skipped scan are ignored.
  const scanIdRef = useRef(cloudSync.scanId);
  const finishedRef = useRef(false);
  // The bar never moves back, even when a stage's estimate runs ahead of the worker's next report
  const [maxProgress, setMaxProgress] = useState(0);

  const scanMesh = reviewDraft?.scanMesh;
  const hasDraft = Boolean(reviewDraft);
  const needsCloud = Boolean(scanMesh?.rawCaptureUri && scanMesh?.meshUri);
  // The room's mesh is in, but its furniture and wall fills are still being made: it opens once they are in as well
  // (scanCloudSync stops waiting for them after a few minutes, or when they fail)
  const meshIn = needsCloud && scanMesh.cloudEnhanced === true;
  const readyToOpen = hasDraft && (!needsCloud || (meshIn && cloudSync.status !== 'enhancing'));

  useEffect(() => subscribeScanCloudSync(next => {
    if (next.scanId === scanIdRef.current) setCloudSync(next);
  }), []);

  // Wall-clock time, because JS timers pause while the app is in the background.
  useEffect(() => {
    const timer = setInterval(() => {
      const t = Date.now();
      setNow(t);
      const sync = getScanCloudSyncState();
      if (sync.scanId !== scanIdRef.current) return;
      const value = Math.min(estimateScanProgress(sync, t).value, 0.99);
      setMaxProgress(p => (value > p ? value : p));
    }, TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const openEditor = useCallback(() => {
    if (finishedRef.current) return;
    try {
      const { reviewDraft: latest, setReviewDraft, openRoom } = useScanSpaceStore.getState();
      const normalized = normalizeRoom(latest);
      finishedRef.current = true;
      setReviewDraft(null);
      openRoom(normalized, null);
      router.replace('/scanspace/editor');
    } catch (err) {
      finishedRef.current = false;
      setOpenError(err instanceof Error ? err.message : 'This scan could not be opened.');
    }
  }, []);

  useEffect(() => {
    if (finishedRef.current || (hasDraft && !readyToOpen)) return undefined;
    const timer = setTimeout(() => {
      if (hasDraft) openEditor();
      else router.dismissTo('/scanspace');
    }, 0);
    return () => clearTimeout(timer);
  }, [hasDraft, readyToOpen, openEditor]);

  function handleRetry() {
    const draft = useScanSpaceStore.getState().reviewDraft;
    if (!draft) return;
    const onEnhanced = enhancedMesh => {
      useScanSpaceStore.getState().applyEnhancedScanMesh(draft.scanMesh?.rawCaptureUri, enhancedMesh);
    };
    const uploaded = ['synced', 'enhancing', 'enhance_error'].includes(cloudSync.status);
    if (uploaded && cloudSync.scanId && cloudSync.bundlePath) {
      void enhanceScanWithCloudDA3({
        scanId: cloudSync.scanId,
        bundlePath: cloudSync.bundlePath,
        room: draft,
        onEnhanced
      });
    } else {
      void uploadRawScanCapture(draft, { onEnhanced });
    }
    // Both calls publish their new state before their first await; a re-upload has a new scan id.
    const next = getScanCloudSyncState();
    const restartedAt = Date.now();
    scanIdRef.current = next.scanId;
    setMaxProgress(0);
    setCloudSync(next);
    setStartedAt(restartedAt);
    setNow(restartedAt);
  }

  const elapsedMs = now - startedAt;
  const uploadFailed = cloudSync.status === 'error';
  const enhanceFailed = cloudSync.status === 'enhance_error';
  const timedOut = elapsedMs >= TIMEOUT_MS;
  const stopped = !readyToOpen && (uploadFailed || enhanceFailed || timedOut);

  const megabytes = cloudSync.bundleBytes > 0 ? ` (${(cloudSync.bundleBytes / (1024 * 1024)).toFixed(1)} MB)` : '';
  const estimate = estimateScanProgress(cloudSync, now);
  const progress = readyToOpen ? 1 : maxProgress;
  const stepText = !needsCloud || readyToOpen ? 'Opening your room…' : scanProgressLabel(estimate, megabytes);

  let problemTitle = 'This is taking longer than expected';
  let problemText = 'DA3 has not finished after 20 minutes. You can try again or open the phone scan now.';
  if (openError) {
    problemTitle = 'This scan could not be opened';
    problemText = openError;
  } else if (uploadFailed) {
    problemTitle = 'The scan did not upload';
    problemText = cloudSync.error || 'Check your connection and try again.';
  } else if (enhanceFailed) {
    problemTitle = 'DA3 could not finish this room';
    problemText = cloudSync.error || 'You can try again or open the phone scan now.';
  }

  return <View style={[styles.screen, {
    backgroundColor: colors.background,
    paddingTop: Math.max(insets.top, Spacing.lg),
    paddingBottom: Math.max(insets.bottom, Spacing.lg)
  }]}>
      {openError || stopped ? <View style={styles.center}>
          <View style={[styles.iconCircle, { backgroundColor: colors.dangerSoft }]}>
            <Ionicons name="cloud-offline-outline" size={28} color={colors.danger} />
          </View>
          <Text style={[styles.title, { color: colors.ink }]}>{problemTitle}</Text>
          <Text style={[styles.body, { color: colors.muted }]}>{problemText}</Text>
          <View style={styles.actions}>
            {openError ? <Pressable accessibilityRole="button" onPress={() => router.dismissTo('/scanspace')} style={[styles.button, { backgroundColor: colors.accent }]}>
                <Text style={[styles.buttonText, { color: colors.onAccent }]}>Back to ScanSpace</Text>
              </Pressable> : <>
                <Pressable accessibilityRole="button" onPress={handleRetry} style={[styles.button, { backgroundColor: colors.accent }]}>
                  <Ionicons name="refresh" size={18} color={colors.onAccent} />
                  <Text style={[styles.buttonText, { color: colors.onAccent }]}>Retry DA3</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={openEditor} style={[styles.button, styles.outlineButton, { backgroundColor: colors.surface, borderColor: colors.line }]}>
                  <Text style={[styles.buttonText, { color: colors.ink }]}>Open phone scan</Text>
                </Pressable>
              </>}
          </View>
        </View> : <>
          <View style={styles.center}>
            {needsCloud && !readyToOpen ? <>
                <KeepScreenAwake />
                <Text style={[styles.percent, { color: colors.ink }]}>{Math.round(progress * 100)}%</Text>
                <Text accessibilityLiveRegion="polite" style={[styles.title, { color: colors.ink }]}>{stepText}</Text>
                <ProgressBar value={progress} trackColor={colors.line} fillColor={colors.accent} />
                <Text style={[styles.body, { color: colors.muted }]}>
                  {formatElapsed(elapsedMs)} elapsed · about 11 minutes in all. Keep the app open.
                </Text>
              </> : <>
                <ActivityIndicator size="large" color={colors.link} />
                <Text accessibilityLiveRegion="polite" style={[styles.title, { color: colors.ink }]}>{stepText}</Text>
              </>}
          </View>
          {needsCloud && !readyToOpen ? <Pressable accessibilityRole="button" onPress={openEditor} hitSlop={8} style={styles.skip}>
              <Text style={[styles.skipText, { color: colors.muted }]}>{meshIn ? 'Open now, finish the furniture later' : 'Skip, use phone scan'}</Text>
            </Pressable> : null}
        </>}
    </View>;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    paddingHorizontal: Spacing.xxl
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.md
  },
  iconCircle: {
    width: 60,
    height: 60,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  title: {
    fontSize: 19,
    lineHeight: 24,
    fontWeight: '600',
    textAlign: 'center'
  },
  percent: {
    fontSize: 34,
    lineHeight: 40,
    fontWeight: '700',
    fontVariant: ['tabular-nums']
  },
  track: {
    alignSelf: 'stretch',
    height: 8,
    borderRadius: Radii.pill,
    overflow: 'hidden'
  },
  fill: {
    height: '100%',
    borderRadius: Radii.pill
  },
  body: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center'
  },
  actions: {
    alignSelf: 'stretch',
    gap: Spacing.md,
    marginTop: Spacing.md
  },
  button: {
    minHeight: 50,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm
  },
  outlineButton: {
    borderWidth: 1
  },
  buttonText: {
    fontSize: 15,
    fontWeight: '700'
  },
  skip: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center'
  },
  skipText: {
    fontSize: 14,
    fontWeight: '600'
  }
});
