/**
 * Test builds only: records a small video of the AR view (camera, blue tint, white mesh) and uploads it
 * next to the scan. Off unless the app is built with EXPO_PUBLIC_SCAN_DEBUG_RECORDING=1.
 */
export const SCAN_DEBUG_RECORDING = process.env.EXPO_PUBLIC_SCAN_DEBUG_RECORDING === '1';
