import { Platform } from 'react-native';

/**
 * Anchor Hardware storefront & ScanSpace design tokens.
 * Directly mirrors customer/src/storefront/theme.css.
 */
export const ShopColors = {
  light: {
    background: '#fdfdfd',
    surface: '#f3f3f5',
    elevated: '#fdfdfd',
    ink: '#1d1d1f',
    muted: '#626269',
    line: '#dedee3',
    accent: '#bb471b',
    accentHover: '#a23b14',
    accentSoft: '#fbede7',
    onAccent: '#fdfdfd',
    glass: 'rgba(253, 253, 253, 0.92)',
    overlay: 'rgba(20, 20, 22, 0.42)',
    success: '#206a42',
    successSoft: '#e9f5ee',
    danger: '#a03229',
    dangerSoft: '#fbecea',
    warning: '#9a5b13',
    warningSoft: '#fdf4e6',
    imageBackdrop: '#f5f5f7',
    tabBarBg: '#fdfdfd'
  },
  dark: {
    background: '#141416',
    surface: '#222225',
    elevated: '#2c2c2f',
    ink: '#f5f5f7',
    muted: '#b1b1b9',
    line: '#404045',
    accent: '#ff9c72',
    accentHover: '#ffb18f',
    accentSoft: '#39271f',
    onAccent: '#24160f',
    glass: 'rgba(20, 20, 22, 0.92)',
    overlay: 'rgba(0, 0, 0, 0.6)',
    success: '#83d6a2',
    successSoft: '#1a3023',
    danger: '#ffaba2',
    dangerSoft: '#39211f',
    warning: '#f3b76a',
    warningSoft: '#332614',
    imageBackdrop: '#f5f5f7',
    tabBarBg: '#1c1c1f'
  }
};

export const Radii = {
  card: 24,
  cardSm: 18,
  field: 14,
  chip: 12,
  pill: 999
};

export const Spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  section: 32
};

export const Fonts = Platform.select({
  ios: {
    sans: 'System',
    mono: 'Menlo'
  },
  android: {
    sans: 'sans-serif',
    mono: 'monospace'
  },
  default: {
    sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    mono: 'monospace'
  }
});

// Keep backwards-compatible exports for any starter helpers if referenced
export const Colors = {
  light: {
    text: ShopColors.light.ink,
    background: ShopColors.light.background,
    backgroundElement: ShopColors.light.surface,
    backgroundSelected: ShopColors.light.accentSoft,
    textSecondary: ShopColors.light.muted
  },
  dark: {
    text: ShopColors.dark.ink,
    background: ShopColors.dark.background,
    backgroundElement: ShopColors.dark.surface,
    backgroundSelected: ShopColors.dark.accentSoft,
    textSecondary: ShopColors.dark.muted
  }
};
