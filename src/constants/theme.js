import { Platform } from 'react-native';

/**
 * Anchor Hardware — Apple Store / modern retail palette.
 * Pure white canvas in light mode, calm deep charcoal in dark mode,
 * with subtle low-contrast surfaces and sparing terracotta accent.
 */
export const ShopColors = {
  light: {
    background: '#ffffff',
    surface: '#f5f5f7', // gentle off-white card/tile surface
    elevated: '#ffffff',
    fill: '#f0f0f3', // subtle interactive fill (search, steppers)
    fillStrong: '#e5e5ea',
    ink: '#1d1d1f', // soft obsidian (easier on the eyes than #000)
    muted: '#6e6e73',
    tertiary: '#a1a1a6',
    line: 'rgba(0, 0, 0, 0.08)',
    accent: '#bb471b',
    accentHover: '#a23b14',
    accentSoft: '#faf0eb',
    onAccent: '#ffffff',
    glass: 'rgba(255, 255, 255, 0.82)',
    glassBorder: 'rgba(0, 0, 0, 0.06)',
    overlay: 'rgba(0, 0, 0, 0.32)',
    success: '#248a3d',
    successSoft: '#eef7f0',
    danger: '#c92a2a',
    dangerSoft: '#fdf0f0',
    warning: '#b25000',
    warningSoft: '#fdf4ea',
    imageBackdrop: '#f5f5f7',
    tabBarBg: '#ffffff'
  },
  dark: {
    background: '#111113', // calm deep charcoal instead of harsh #000
    surface: '#1b1b1e', // gentle lift, low harshness
    elevated: '#232327',
    fill: '#242428',
    fillStrong: '#303036',
    ink: '#f5f5f7',
    muted: '#9a9aa2',
    tertiary: '#63636a',
    line: 'rgba(255, 255, 255, 0.09)',
    accent: '#ff9c72',
    accentHover: '#ffb18f',
    accentSoft: 'rgba(255, 156, 114, 0.14)',
    onAccent: '#1c120d',
    glass: 'rgba(24, 24, 27, 0.82)',
    glassBorder: 'rgba(255, 255, 255, 0.09)',
    overlay: 'rgba(0, 0, 0, 0.58)',
    success: '#4cd964',
    successSoft: 'rgba(76, 217, 100, 0.14)',
    danger: '#ff6b6b',
    dangerSoft: 'rgba(255, 107, 107, 0.14)',
    warning: '#ffb340',
    warningSoft: 'rgba(255, 179, 64, 0.14)',
    imageBackdrop: '#f2f2f4', // keep white-background product photos natural
    tabBarBg: '#141416'
  }
};

export const Radii = {
  card: 20,
  cardSm: 16,
  row: 14,
  field: 12,
  chip: 10,
  pill: 999
};

export const Spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  section: 36
};

/** Clean Apple SF Pro typography hierarchy. */
export const Type = {
  largeTitle: { fontSize: 34, lineHeight: 40, fontWeight: '700', letterSpacing: -0.4 },
  title1: { fontSize: 28, lineHeight: 33, fontWeight: '700', letterSpacing: -0.5 },
  title2: { fontSize: 22, lineHeight: 27, fontWeight: '700', letterSpacing: -0.35 },
  title3: { fontSize: 19, lineHeight: 24, fontWeight: '600', letterSpacing: -0.25 },
  headline: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2 },
  body: { fontSize: 16, lineHeight: 22, fontWeight: '400', letterSpacing: -0.15 },
  callout: { fontSize: 15, lineHeight: 21, fontWeight: '400', letterSpacing: -0.15 },
  subhead: { fontSize: 14, lineHeight: 20, fontWeight: '400', letterSpacing: -0.1 },
  footnote: { fontSize: 13, lineHeight: 18, fontWeight: '400', letterSpacing: -0.05 },
  caption: { fontSize: 12, lineHeight: 16, fontWeight: '400', letterSpacing: 0 },
  caption2: { fontSize: 11, lineHeight: 14, fontWeight: '500', letterSpacing: 0.2 }
};

export const Fonts = Platform.select({
  ios: {
    sans: 'System',
    rounded: 'ui-rounded',
    mono: 'Menlo'
  },
  android: {
    sans: 'sans-serif',
    rounded: 'sans-serif',
    mono: 'monospace'
  },
  default: {
    sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    rounded: 'ui-rounded, -apple-system, sans-serif',
    mono: 'monospace'
  }
});

// Backwards-compatible exports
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
