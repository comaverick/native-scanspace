import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useKeepAwake } from 'expo-keep-awake';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Radii, Spacing } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { normalizeRoom } from '@/features/scanspace/core/domain';
import { enhanceScanWithCloudDA3, getScanCloudSyncState, subscribeScanCloudSync, uploadRawScanCapture } from '@/features/scanspace/core/scanCloudSync';
import { useScanSpaceStore } from '@/features/scanspace/store';

const TIMEOUT_MS = 6 * 60 * 1000;

function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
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

  const scanMesh = reviewDraft?.scanMesh;
  const hasDraft = Boolean(reviewDraft);
  const needsCloud = Boolean(scanMesh?.rawCaptureUri && scanMesh?.meshUri);
  const readyToOpen = hasDraft && (!needsCloud || scanMesh.cloudEnhanced === true);

  useEffect(() => subscribeScanCloudSync(next => {
    if (next.scanId === scanIdRef.current) setCloudSync(next);
  }), []);

  // Wall-clock time, because JS timers pause while the app is in the background.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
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
    setCloudSync(next);
    setStartedAt(restartedAt);
    setNow(restartedAt);
  }

  const elapsedMs = now - startedAt;
  const uploadFailed = cloudSync.status === 'error';
  const enhanceFailed = cloudSync.status === 'enhance_error';
  const timedOut = elapsedMs >= TIMEOUT_MS;
  const stopped = !readyToOpen && (uploadFailed || enhanceFailed || timedOut);

  const isUploading = cloudSync.status === 'uploading';
  const megabytes = cloudSync.bundleBytes > 0 ? ` (${(cloudSync.bundleBytes / (1024 * 1024)).toFixed(1)} MB)` : '';
  const stepText = !needsCloud || readyToOpen
    ? 'Opening your room…'
    : isUploading
      ? `Uploading scan…${megabytes}`
      : 'Building high-quality 3D room (DA3)…';

  let problemTitle = 'This is taking longer than expected';
  let problemText = 'DA3 has not finished after 6 minutes. You can try again or open the phone scan now.';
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
            <ActivityIndicator size="large" color={colors.accent} />
            <Text accessibilityLiveRegion="polite" style={[styles.title, { color: colors.ink }]}>{stepText}</Text>
            {needsCloud && !readyToOpen ? <>
                <KeepScreenAwake />
                <Text style={[styles.elapsed, { color: colors.ink }]}>{formatElapsed(elapsedMs)}</Text>
                <Text style={[styles.body, { color: colors.muted }]}>
                  This takes about 3 minutes. Keep the app open.
                </Text>
              </> : null}
          </View>
          {needsCloud && !readyToOpen ? <Pressable accessibilityRole="button" onPress={openEditor} hitSlop={8} style={styles.skip}>
              <Text style={[styles.skipText, { color: colors.muted }]}>Skip, use phone scan</Text>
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
  elapsed: {
    fontSize: 28,
    lineHeight: 33,
    fontWeight: '700',
    fontVariant: ['tabular-nums']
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
