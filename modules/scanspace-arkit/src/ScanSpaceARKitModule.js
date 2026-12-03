import { Platform } from 'react-native';
import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core';

const nativeModule = Platform.OS === 'ios' ? requireOptionalNativeModule('ScanSpaceARKit') : null;

export function isNativeARKitAvailable() {
  return Boolean(nativeModule);
}

export function getNativeARCapabilities() {
  if (!nativeModule) {
    return {
      nativeModuleAvailable: false,
      arkitSupported: false,
      lidarSupported: false,
      roomPlanSupported: false,
      neuralDepthAvailable: false,
      recommendedMode: 'unsupported'
    };
  }
  try {
    return nativeModule.getCapabilities();
  } catch {
    return {
      nativeModuleAvailable: false,
      arkitSupported: false,
      lidarSupported: false,
      roomPlanSupported: false,
      neuralDepthAvailable: false,
      recommendedMode: 'unsupported'
    };
  }
}
let cachedNativeView = null;

export function getNativeScanSpaceARView() {
  if (!nativeModule) return null;
  if (!cachedNativeView) {
    try {
      cachedNativeView = requireNativeViewManager('ScanSpaceARKit');
    } catch {
      cachedNativeView = null;
    }
  }
  return cachedNativeView;
}
