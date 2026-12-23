import { Platform, useWindowDimensions } from 'react-native';
import { Spacing } from '@/constants/theme';

const WIDEST = 1120;

/** How a screen fits its window: pages stay centred on a wide one, and lists of products get more columns. */
export function usePage(widest = WIDEST) {
  const { width } = useWindowDimensions();
  return {
    wide: width >= 760,
    columns: width >= 1000 ? 4 : width >= 760 ? 3 : 2,
    // The header lines up with the page below it.
    gutter: Math.max(0, (width - WIDEST) / 2) + Spacing.lg,
    // In a browser the tab bar floats over the end of the page.
    page: { width: '100%', maxWidth: widest, alignSelf: 'center', ...(Platform.OS === 'web' ? { paddingBottom: 112 } : {}) }
  };
}
