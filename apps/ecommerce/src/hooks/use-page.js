import { Platform, useWindowDimensions } from 'react-native';
import { Spacing } from '@/constants/theme';

const WIDEST = 1120;

/** How a screen fits its window: pages stay centred on a wide one, and lists of products get more columns. */
export function usePage(widest = WIDEST) {
  const { width } = useWindowDimensions();
  const wide = width >= 760;
  const inBrowser = Platform.OS === 'web';
  const side = wide ? Spacing.xxl : Spacing.lg;
  return {
    width,
    wide,
    // A wide browser window has the menu at the top and the page's title in the page; a phone has a bar for each.
    desktop: inBrowser && wide,
    columns: width >= 1000 ? 4 : wide ? 3 : 2,
    side,
    // The header lines up with the page below it.
    gutter: Math.max(0, (width - WIDEST) / 2) + side,
    // In a phone's browser the tab bar floats over the end of the page.
    page: { width: '100%', maxWidth: widest, alignSelf: 'center', paddingHorizontal: side, ...(inBrowser ? { paddingBottom: wide ? 64 : 112 } : {}) }
  };
}
