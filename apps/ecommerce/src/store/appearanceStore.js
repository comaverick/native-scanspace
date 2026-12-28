import { Appearance, Platform } from 'react-native';
import { create } from 'zustand';
import { storageGet, storageSet } from '@/lib/storage';

const STORAGE_KEY = 'hardware-store-appearance';

/**
 * Pushes the in-app appearance choice down to the native layer so system-drawn UI
 * (Liquid Glass tab bar, navigation headers, sheets, menus, keyboards) matches it.
 */
function applyNativeColorScheme(appearance) {
  if (Platform.OS === 'web') return;
  try {
    Appearance.setColorScheme(appearance === 'system' ? 'unspecified' : appearance);
  } catch {
    // Older runtimes without override support simply keep following the system.
  }
}

export const useStoreAppearance = create(set => ({
  // the shop is made for the dark; light, or as the phone has it, is a choice
  appearance: 'dark',
  hydrated: false,
  setAppearance: appearance => {
    applyNativeColorScheme(appearance);
    set({
      appearance
    });
    void storageSet(STORAGE_KEY, appearance);
  },
  hydrate: async () => {
    const saved = await storageGet(STORAGE_KEY);
    const appearance = ['light', 'system'].includes(saved) ? saved : 'dark';
    applyNativeColorScheme(appearance);
    set({
      appearance,
      hydrated: true
    });
  }
}));
