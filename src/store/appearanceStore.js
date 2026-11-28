import { create } from 'zustand';
import { storageGet, storageSet } from '@/lib/storage';

const STORAGE_KEY = 'hardware-store-appearance';

export const useStoreAppearance = create(set => ({
  appearance: 'system',
  hydrated: false,
  setAppearance: appearance => {
    set({
      appearance
    });
    void storageSet(STORAGE_KEY, appearance);
  },
  hydrate: async () => {
    const saved = await storageGet(STORAGE_KEY);
    const appearance = saved === 'light' || saved === 'dark' ? saved : 'system';
    set({
      appearance,
      hydrated: true
    });
  }
}));
